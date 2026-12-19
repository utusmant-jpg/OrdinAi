import {
  createHash,
  createPublicKey,
  type JsonWebKey,
  randomBytes,
  randomUUID,
  verify,
} from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

import { ModelError, type Transport } from './model-error';

/**
 * "Continue with ChatGPT": counsel signs in with their ChatGPT account and
 * Ordin's requests are paid from their ChatGPT plan instead of an API key.
 * This follows OpenAI's Sign in with ChatGPT flow for open-source, locally
 * run apps: dynamic registration of this installation as an agent host, PKCE
 * with a loopback callback, an ID token checked against OpenAI's keys, and
 * Responses API requests with the plan's access token.
 */
export const CHATGPT_ISSUER = 'https://auth.openai.com';
const AUTHORIZE_URL = CHATGPT_ISSUER + '/api/accounts/authorize';
const TOKEN_URL = CHATGPT_ISSUER + '/api/accounts/oauth/token';
const CONFIGURATION_URL = CHATGPT_ISSUER + '/.well-known/openid-configuration';
export const CHATGPT_RESOURCE = 'https://api.openai.com/v1';
export const CHATGPT_SCOPES =
  'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
export const AGENT_NAME = 'Ordin';
export const CHATGPT_USAGE_PAGE = 'https://chatgpt.com/settings/usage';
const WAIT_MS = 10 * 60 * 1000;
const PREFERRED_PORT = 1455;

/** What Ordin keeps (encrypted) for one ChatGPT account. */
export type ChatGptCredential = {
  email?: string;
  issuer: string;
  subject: string;
  client_id: string;
  ext_agent_host_id: string;
  id_token: string;
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  scopes: string[];
  saved_at: string;
};

/** A registration kept after sign-out so the same client ID is reused. */
export type SavedRegistration = Pick<
  ChatGptCredential,
  'client_id' | 'subject'
> &
  Partial<Pick<ChatGptCredential, 'id_token' | 'email'>>;

export function isChatGptCredential(
  value: unknown
): value is ChatGptCredential {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.client_id === 'string' &&
    typeof v.access_token === 'string' &&
    typeof v.refresh_token === 'string' &&
    typeof v.id_token === 'string' &&
    typeof v.subject === 'string' &&
    typeof v.ext_agent_host_id === 'string' &&
    Array.isArray(v.scopes)
  );
}
export function parseCredential(text: string): ChatGptCredential {
  try {
    const value = JSON.parse(text);
    if (isChatGptCredential(value)) return value;
  } catch {
    // Not a saved account.
  }
  throw new ModelError('Sign in with ChatGPT again in Model settings.');
}

/** A new host identifier for this installation, as OpenAI asks: urn:uuid. */
export function newHostId() {
  return 'urn:uuid:' + randomUUID();
}

const base64url = (bytes: Buffer) => bytes.toString('base64url');
export function pkce() {
  const verifier = base64url(randomBytes(48));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function authorizeUrl(args: {
  redirectUri: string;
  hostId: string;
  state: string;
  nonce: string;
  challenge: string;
  /** A saved account: its issued client ID and hints. */
  saved?: SavedRegistration;
  reconsent?: boolean;
}) {
  const url = new URL(AUTHORIZE_URL);
  const set = (key: string, value: string) => url.searchParams.set(key, value);
  set('client_id', args.saved?.client_id ?? 'dynamic_agent_client');
  if (!args.saved) set('agent_name_hint', AGENT_NAME);
  set('ext_agent_host_id', args.hostId);
  if (args.saved?.id_token) set('id_token_hint', args.saved.id_token);
  if (args.saved?.email) set('login_hint', args.saved.email);
  set('response_type', 'code');
  set('redirect_uri', args.redirectUri);
  set('scope', CHATGPT_SCOPES);
  set('resource', CHATGPT_RESOURCE);
  set('state', args.state);
  set('nonce', args.nonce);
  set('code_challenge_method', 'S256');
  set('code_challenge', args.challenge);
  if (args.reconsent) set('prompt', 'consent');
  return url.href;
}

const page = (title: string, line: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>` +
  `<style>body{font:16px/1.5 system-ui,sans-serif;background:#f7f6f3;color:#1d1d1b;` +
  `display:grid;place-items:center;min-height:90vh;margin:0}main{max-width:28rem;padding:2rem}` +
  `h1{font-size:1.25rem;margin:0 0 .5rem}</style></head><body><main><h1>${title}</h1>` +
  `<p>${line}</p></main></body></html>`;

type Callback = Record<string, string>;

async function listen(onCallback: (query: Callback) => void) {
  const handler = (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/auth/callback') {
      response.writeHead(404).end();
      return;
    }
    const query: Callback = {};
    for (const [key, value] of url.searchParams) query[key] = value;
    const failed = !!query.error || !query.code;
    response
      .writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      .end(
        failed
          ? page(
              'ChatGPT was not connected',
              'You can close this tab and try again in Ordin.'
            )
          : page(
              'Ordin is connecting to ChatGPT',
              'You can close this tab and return to Ordin.'
            )
      );
    onCallback(query);
  };
  const start = (port: number) =>
    new Promise<Server>((resolve, reject) => {
      const server = createServer(handler);
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve(server));
    });
  let server: Server;
  try {
    server = await start(PREFERRED_PORT);
  } catch {
    server = await start(0);
  }
  const { port } = server.address() as AddressInfo;
  return { server, redirectUri: 'http://127.0.0.1:' + port + '/auth/callback' };
}

function decodePart(part: string) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;
}

/** Checks an ID token's signature against OpenAI's keys and its claims. */
export async function validateIdToken(
  token: string,
  expected: { clientId: string; nonce?: string; now?: number },
  transport: Transport,
  signal?: AbortSignal
) {
  const parts = token.split('.');
  if (parts.length !== 3)
    throw new ModelError('ChatGPT returned an unreadable sign-in.');
  const header = decodePart(parts[0]);
  const claims = decodePart(parts[1]);
  if (header.alg !== 'RS256')
    throw new ModelError('ChatGPT returned an unexpected sign-in.');
  const configuration = (await (
    await transport(CONFIGURATION_URL, { signal })
  ).json()) as {
    jwks_uri?: string;
  };
  if (!configuration.jwks_uri?.startsWith('https://'))
    throw new ModelError('ChatGPT sign-in could not be checked.');
  const keys =
    (
      (await (await transport(configuration.jwks_uri, { signal })).json()) as {
        keys?: (JsonWebKey & { kid?: string })[];
      }
    ).keys ?? [];
  const key =
    keys.find(item => item.kid === header.kid) ??
    (keys.length === 1 ? keys[0] : undefined);
  if (!key) throw new ModelError('ChatGPT sign-in could not be checked.');
  const valid = verify(
    'RSA-SHA256',
    Buffer.from(parts[0] + '.' + parts[1]),
    createPublicKey({ key, format: 'jwk' }),
    Buffer.from(parts[2], 'base64url')
  );
  const now = (expected.now ?? Date.now()) / 1000;
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (
    !valid ||
    claims.iss !== CHATGPT_ISSUER ||
    !audience.includes(expected.clientId) ||
    typeof claims.exp !== 'number' ||
    claims.exp < now - 60 ||
    (expected.nonce !== undefined && claims.nonce !== expected.nonce) ||
    typeof claims.sub !== 'string'
  )
    throw new ModelError('ChatGPT sign-in could not be verified. Try again.');
  return {
    subject: claims.sub as string,
    email: typeof claims.email === 'string' ? claims.email : undefined,
  };
}

async function postForm(
  transport: Transport,
  url: string,
  body: Record<string, string>,
  signal?: AbortSignal
) {
  let response: Response;
  try {
    response = await transport(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams(body).toString(),
      signal,
      redirect: 'error',
    });
  } catch {
    throw new ModelError(
      'Could not reach ChatGPT. Check your connection and try again.'
    );
  }
  const data = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  return { status: response.status, data };
}

function credentialFrom(
  data: Record<string, unknown>,
  identity: { subject: string; email?: string },
  clientId: string,
  hostId: string,
  previous?: Partial<ChatGptCredential>
): ChatGptCredential {
  const scopes =
    typeof data.scope === 'string'
      ? data.scope.split(/\s+/).filter(Boolean)
      : (previous?.scopes ?? []);
  if (typeof data.access_token !== 'string')
    throw new ModelError('ChatGPT did not return access for this account.');
  return {
    ...(identity.email
      ? { email: identity.email }
      : previous?.email
        ? { email: previous.email }
        : {}),
    issuer: CHATGPT_ISSUER,
    subject: identity.subject,
    client_id: clientId,
    ext_agent_host_id: hostId,
    id_token:
      typeof data.id_token === 'string'
        ? data.id_token
        : (previous?.id_token ?? ''),
    access_token: data.access_token,
    refresh_token:
      typeof data.refresh_token === 'string'
        ? data.refresh_token
        : (previous?.refresh_token ?? ''),
    token_type:
      typeof data.token_type === 'string' ? data.token_type : 'Bearer',
    expires_in: typeof data.expires_in === 'number' ? data.expires_in : 3600,
    scopes,
    saved_at: new Date().toISOString(),
  };
}

/** Opens the browser, waits for the callback and returns the saved account. */
export async function signInWithChatGpt(args: {
  openExternal: (url: string) => Promise<void> | void;
  transport: Transport;
  signal: AbortSignal;
  hostId: string;
  saved?: SavedRegistration;
  reconsent?: boolean;
}): Promise<ChatGptCredential> {
  const state = base64url(randomBytes(24));
  const nonce = base64url(randomBytes(24));
  const { verifier, challenge } = pkce();
  let resolveCallback!: (query: Callback) => void;
  const callback = new Promise<Callback>(
    resolve => (resolveCallback = resolve)
  );
  const { server, redirectUri } = await listen(query => {
    if (query.state === state) resolveCallback(query);
  });
  try {
    await args.openExternal(
      authorizeUrl({
        redirectUri,
        hostId: args.hostId,
        state,
        nonce,
        challenge,
        ...(args.saved ? { saved: args.saved } : {}),
        reconsent: args.reconsent,
      })
    );
    const timeout = new Promise<never>((_, reject) => {
      const timer = setTimeout(
        () => reject(new ModelError('ChatGPT sign-in timed out. Try again.')),
        WAIT_MS
      );
      args.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new ModelError('ChatGPT sign-in stopped.'));
      });
    });
    const query = await Promise.race([callback, timeout]);
    if (query.error)
      throw new ModelError(
        query.error === 'access_denied'
          ? 'ChatGPT was not connected: permission was not given.'
          : 'ChatGPT sign-in did not finish. Try again.'
      );
    const clientId = args.saved?.client_id ?? query.client_id;
    if (!clientId || clientId === 'dynamic_agent_client')
      throw new ModelError(
        'ChatGPT did not finish registering Ordin. Try again.'
      );
    if (
      args.saved &&
      query.client_id &&
      query.client_id !== args.saved.client_id
    )
      throw new ModelError('ChatGPT returned a different account. Try again.');
    const exchanged = await postForm(
      args.transport,
      TOKEN_URL,
      {
        grant_type: 'authorization_code',
        client_id: clientId,
        code: query.code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        resource: CHATGPT_RESOURCE,
      },
      args.signal
    );
    if (exchanged.status !== 200 || typeof exchanged.data.id_token !== 'string')
      throw new ModelError(
        'ChatGPT sign-in could not be completed. Try again.'
      );
    const identity = await validateIdToken(
      exchanged.data.id_token,
      { clientId, nonce },
      args.transport,
      args.signal
    );
    if (args.saved && identity.subject !== args.saved.subject)
      throw new ModelError(
        'That is a different ChatGPT account. Sign out first to switch.'
      );
    const credential = credentialFrom(
      exchanged.data,
      identity,
      clientId,
      args.hostId,
      args.saved
    );
    if (!credential.scopes.includes(PLAN_SCOPE))
      throw new ModelError(
        'ChatGPT signed in, but did not allow Ordin to use your plan. Choose Continue with ChatGPT again and allow plan use.'
      );
    return credential;
  } finally {
    server.close();
  }
}

const REFRESH_EARLY_MS = 5 * 60 * 1000;
export function needsRefresh(credential: ChatGptCredential, now = Date.now()) {
  const saved = Date.parse(credential.saved_at);
  if (!Number.isFinite(saved)) return true;
  return saved + credential.expires_in * 1000 - REFRESH_EARLY_MS <= now;
}

export async function refreshCredential(
  credential: ChatGptCredential,
  transport: Transport,
  signal?: AbortSignal
): Promise<ChatGptCredential> {
  const refreshed = await postForm(
    transport,
    TOKEN_URL,
    {
      grant_type: 'refresh_token',
      client_id: credential.client_id,
      refresh_token: credential.refresh_token,
      resource: CHATGPT_RESOURCE,
    },
    signal
  );
  if (refreshed.status !== 200) {
    const code = String(refreshed.data.error ?? '');
    if (code === 'invalid_client')
      throw new ModelError(
        'ChatGPT no longer recognises this installation. Sign in with ChatGPT again.'
      );
    throw new ModelError(
      'Your ChatGPT sign-in expired. Choose Continue with ChatGPT in Model settings.'
    );
  }
  return credentialFrom(
    refreshed.data,
    { subject: credential.subject, email: credential.email },
    credential.client_id,
    credential.ext_agent_host_id,
    credential
  );
}

/** Ends the renewable session at OpenAI. Returns false when that was not confirmed. */
export async function revokeCredential(
  credential: ChatGptCredential,
  transport: Transport
) {
  try {
    const configuration = (await (
      await transport(CONFIGURATION_URL)
    ).json()) as {
      revocation_endpoint?: string;
    };
    if (!configuration.revocation_endpoint?.startsWith('https://'))
      return false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await postForm(
        transport,
        configuration.revocation_endpoint,
        {
          token: credential.refresh_token,
          token_type_hint: 'refresh_token',
          client_id: credential.client_id,
        }
      );
      if (result.status === 200) return true;
      if (result.status < 500) return false;
      await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
    }
  } catch {
    // Signing out on this computer still goes ahead.
  }
  return false;
}

/** The account's models, in the order ChatGPT lists them. */
export async function chatGptModels(
  accessToken: string,
  transport: Transport,
  signal?: AbortSignal
) {
  let response: Response;
  try {
    response = await transport(CHATGPT_RESOURCE + '/models', {
      headers: { Authorization: 'Bearer ' + accessToken },
      signal,
      redirect: 'error',
    });
  } catch {
    throw new ModelError(
      'Could not reach ChatGPT. Check your connection and try again.'
    );
  }
  if (!response.ok) throw await planError(response);
  const data = (await response.json()) as Record<string, unknown>;
  const list = Array.isArray(data.models)
    ? data.models
    : Array.isArray(data.data)
      ? data.data
      : [];
  const ids = list
    .map(item => item as Record<string, unknown>)
    .filter(item => item.visibility === undefined || item.visibility === 'list')
    .map(item =>
      typeof item.slug === 'string'
        ? item.slug
        : typeof item.id === 'string'
          ? item.id
          : ''
    )
    .filter(id => /^[\w.:-]{1,120}$/.test(id));
  if (!ids.length)
    throw new ModelError('ChatGPT listed no models for this account.');
  return ids;
}

const PLAN_ERRORS: Record<string, string> = {
  subscription_sharing_user_not_eligible:
    'This ChatGPT account or workspace cannot be used in other apps. Choose another provider.',
  subscription_sharing_usage_limit_exceeded:
    'Your ChatGPT plan limit for Ordin is reached. Check ChatGPT Settings › Usage (chatgpt.com/settings/usage), or choose another provider for now.',
  subscription_sharing_usage_unavailable:
    'ChatGPT could not check your plan just now. Try again in a minute.',
  subscription_sharing_unsupported_capability:
    'ChatGPT plans do not support this kind of request. Choose another provider for it.',
  subscription_sharing_route_not_supported:
    'ChatGPT plans do not support this kind of request. Choose another provider for it.',
  subscription_sharing_invalid_user:
    'Your ChatGPT sign-in is no longer valid. Choose Continue with ChatGPT in Model settings.',
  chatpass_v2_scope_not_authorized:
    'ChatGPT did not allow this request for your plan. Sign in with ChatGPT again.',
  chatpass_v2_invalid_authorization_context:
    'ChatGPT did not allow this request for your plan. Sign in with ChatGPT again.',
  subscription_sharing_user_unavailable:
    'ChatGPT is busy. Try again in a minute.',
};
export function planErrorMessage(code: unknown, status?: number) {
  if (typeof code === 'string' && PLAN_ERRORS[code]) return PLAN_ERRORS[code];
  if (status === 401)
    return 'ChatGPT did not accept your sign-in. Choose Continue with ChatGPT in Model settings.';
  if (status === 403)
    return 'ChatGPT refused this request for your plan or region.';
  if (status === 429)
    return PLAN_ERRORS.subscription_sharing_usage_limit_exceeded;
  if (status === 404)
    return 'That ChatGPT model is not available to your plan. Refresh the model list.';
  if (status && status >= 500)
    return 'ChatGPT is temporarily unavailable. Try again later.';
  return 'ChatGPT could not accept the request. Check your model and message length.';
}
export async function planError(response: Response) {
  const body = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  const error = body.error as Record<string, unknown> | undefined;
  return new ModelError(planErrorMessage(error?.code, response.status));
}

/** One Responses request on the plan, streamed to completion. */
export async function planResponse(
  accessToken: string,
  body: Record<string, unknown>,
  transport: Transport,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await transport(CHATGPT_RESOURCE + '/responses', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({ ...body, store: false, stream: true }),
      signal,
      redirect: 'error',
    });
  } catch {
    if (signal.aborted)
      throw new ModelError('ChatGPT took too long to respond. Try again.');
    throw new ModelError(
      'Could not reach ChatGPT. Check your connection and try again.'
    );
  }
  if (!response.ok || !response.body) throw await planError(response);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const output: Record<string, unknown>[] = [];
  let completed: Record<string, unknown> | undefined;
  const handle = (data: string) => {
    if (!data || data === '[DONE]') return;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    const type = event.type;
    if (
      type === 'response.output_item.done' &&
      event.item &&
      typeof event.item === 'object'
    )
      output.push(event.item as Record<string, unknown>);
    else if (type === 'response.completed')
      completed = (event.response as Record<string, unknown>) ?? {};
    else if (type === 'response.failed' || type === 'error') {
      const failed =
        (event.response as Record<string, unknown> | undefined)?.error ??
        event.error ??
        event;
      throw new ModelError(
        planErrorMessage((failed as Record<string, unknown>)?.code)
      );
    } else if (type === 'response.incomplete')
      throw new ModelError(
        'ChatGPT stopped before finishing the answer. Try again.'
      );
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const chunk = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const data = chunk
          .split('\n')
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart())
          .join('\n');
        handle(data);
      }
    }
    if (buffer.trim())
      handle(
        buffer
          .split('\n')
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart())
          .join('\n')
      );
  } catch (error) {
    if (error instanceof ModelError) throw error;
    if (signal.aborted)
      throw new ModelError('ChatGPT took too long to respond. Try again.');
    throw new ModelError('The connection to ChatGPT dropped. Try again.');
  } finally {
    reader.releaseLock();
  }
  if (!completed)
    throw new ModelError(
      'The connection to ChatGPT dropped before the answer finished. Try again.'
    );
  const finalOutput =
    Array.isArray(completed.output) && completed.output.length
      ? completed.output
      : output;
  return { ...completed, output: finalOutput };
}
