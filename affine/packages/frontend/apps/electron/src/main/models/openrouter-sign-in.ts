import { createHash, randomBytes } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

import { ModelError, type Transport } from './provider';

/**
 * "Sign in with OpenRouter": counsel signs in on OpenRouter's own page in the
 * browser, OpenRouter returns a one-time code to a page Ordin serves on this
 * computer, and Ordin trades the code for a key tied to counsel's account.
 * The code is useless without the verifier, which never leaves this process.
 * OpenRouter bills counsel directly; Ordin holds no payment details.
 */

/** The spending cap OpenRouter suggests for the new key; counsel can change it. */
export const OPENROUTER_SUGGESTED_LIMIT = 10;
const WAIT_MS = 10 * 60 * 1000;

function base64url(bytes: Buffer) {
  return bytes.toString('base64url');
}
export function pkcePair() {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function openRouterAuthUrl(
  callback: string,
  challenge: string,
  state: string
) {
  const url = new URL('https://openrouter.ai/auth');
  url.searchParams.set('callback_url', callback);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('key_label', 'Ordin');
  url.searchParams.set('limit', String(OPENROUTER_SUGGESTED_LIMIT));
  url.searchParams.set('state', state);
  return url.href;
}

const page = (title: string, line: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>` +
  `<style>body{font:16px/1.5 system-ui,sans-serif;background:#f7f6f3;color:#1d1d1b;` +
  `display:grid;place-items:center;min-height:90vh;margin:0}main{max-width:28rem;padding:2rem}` +
  `h1{font-size:1.25rem;margin:0 0 .5rem}</style></head><body><main><h1>${title}</h1>` +
  `<p>${line}</p></main></body></html>`;

type Callback = { code?: string; state?: string };

/** Listens on 127.0.0.1 and ::1 at one free port for the single callback. */
async function callbackServer(onCallback: (result: Callback) => void) {
  const handler = (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/callback') {
      response.writeHead(404).end();
      return;
    }
    const code = url.searchParams.get('code') ?? undefined;
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    });
    response.end(
      code
        ? page('You are signed in', 'Return to Ordin. You can close this tab.')
        : page('Sign-in was not completed', 'Return to Ordin to try again.')
    );
    onCallback({ code, state: url.searchParams.get('state') ?? undefined });
  };
  const servers: Server[] = [];
  const v4 = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    v4.once('error', reject);
    v4.listen(0, '127.0.0.1', () => resolve());
  });
  servers.push(v4);
  const port = (v4.address() as AddressInfo).port;
  // A browser may resolve "localhost" to ::1; answer there too if possible.
  const v6 = createServer(handler);
  await new Promise<void>(resolve => {
    v6.once('error', () => resolve());
    v6.listen(port, '::1', () => {
      servers.push(v6);
      resolve();
    });
  });
  return {
    callback: `http://localhost:${port}/callback`,
    close: () => {
      for (const server of servers) {
        server.closeAllConnections?.();
        server.close();
      }
    },
  };
}

/**
 * Runs the sign-in and returns the new key. Rejects with a plain sentence when
 * counsel cancels, closes the page, or ten minutes pass.
 */
export async function signInWithOpenRouter(options: {
  openExternal: (url: string) => Promise<void>;
  transport: Transport;
  signal?: AbortSignal;
  waitMs?: number;
}): Promise<string> {
  const { verifier, challenge } = pkcePair();
  const state = base64url(randomBytes(16));
  let settle!: (result: Callback) => void;
  const answered = new Promise<Callback>(resolve => {
    settle = resolve;
  });
  const server = await callbackServer(result => {
    // Ignore a stray request that carries someone else's state.
    if (result.state === state || !result.code) settle(result);
  });
  try {
    await options.openExternal(
      openRouterAuthUrl(server.callback, challenge, state)
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopped = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new ModelError(
              'Sign-in took too long. Choose Sign in with OpenRouter to try again.'
            )
          ),
        options.waitMs ?? WAIT_MS
      );
      options.signal?.addEventListener(
        'abort',
        () => reject(new ModelError('Sign-in was cancelled.')),
        { once: true }
      );
    });
    let result: Callback;
    try {
      result = await Promise.race([answered, stopped]);
    } finally {
      clearTimeout(timer);
    }
    if (!result.code)
      throw new ModelError(
        'OpenRouter sign-in was not completed. Choose Sign in with OpenRouter to try again.'
      );
    let response: Response;
    try {
      response = await options.transport(
        'https://openrouter.ai/api/v1/auth/keys',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: result.code,
            code_verifier: verifier,
            code_challenge_method: 'S256',
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(30000),
        }
      );
    } catch {
      throw new ModelError(
        'Could not reach OpenRouter. Check the internet connection and try again.'
      );
    }
    const body = (await response.json().catch(() => null)) as {
      key?: unknown;
    } | null;
    const key = typeof body?.key === 'string' ? body.key.trim() : '';
    if (!response.ok || !/^[\x21-\x7e]{1,4096}$/.test(key))
      throw new ModelError(
        'OpenRouter did not finish the sign-in. Choose Sign in with OpenRouter to try again.'
      );
    return key;
  } finally {
    server.close();
  }
}
