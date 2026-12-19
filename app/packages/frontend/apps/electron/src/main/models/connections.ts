import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  type ClaudeEffort,
  isGatewayProvider,
  type ModelBridge,
  type ModelResult,
  type ModelSelection,
  type ModelSettings,
  PROVIDER_IDS,
  type ProviderId,
} from '../../shared/ordin-models';
import {
  encodeEvidenceModel,
  isProviderTranscriptionModel,
  isProviderVisionModel,
} from '../evidence/catalog';
import {
  type ChatGptCredential,
  chatGptModels,
  needsRefresh,
  parseCredential,
  refreshCredential,
  revokeCredential,
  type SavedRegistration,
} from './chatgpt';
import { discoverGatewayModels, gatewayLists } from './gateway';
import {
  discoverModels,
  ModelError,
  normalizeMessages,
  sendMessages,
  type Transport,
  validModelId,
} from './provider';

type Connection = {
  ciphertext: string;
  models: string[];
  mediaModels?: string[];
  /** The signed-in account's email, for a provider connected by signing in. */
  account?: string;
  /**
   * Set only for a key held in memory because this computer has no protected
   * credential storage. Never written to disk.
   */
  sessionKey?: string;
};
type State = {
  paused?: ProviderId[];
  claudeEffort?: ClaudeEffort;
  providers: Partial<Record<ProviderId, Connection>>;
  defaultModel: ModelSelection | null;
  botModel: ModelSelection | null;
};
type Vault = {
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
  isEncryptionAvailable(): boolean;
};
const providers: ProviderId[] = [...PROVIDER_IDS];

// Keys connected while protected storage is unavailable (for example Linux
// without a running keyring) live here for this app session only. Keyed by the
// settings file so every main-process consumer of that file (chat, evidence
// processing, recording index) sees the same connection.
type SessionConnection = {
  key: string;
  models: string[];
  mediaModels?: string[];
  account?: string;
};
const sessionConnections = new Map<
  string,
  Partial<Record<ProviderId, SessionConnection>>
>();
function sessionStore(file: string) {
  const id = path.resolve(file);
  let store = sessionConnections.get(id);
  if (!store) {
    store = {};
    sessionConnections.set(id, store);
  }
  return store;
}

function providerId(id: unknown): asserts id is ProviderId {
  if (!providers.includes(id as ProviderId))
    throw new ModelError('Choose a supported provider.');
}
function accountId(id: ProviderId) {
  return isGatewayProvider(id) ? 'vercel' : id;
}
function paused(state: State, provider: ProviderId) {
  return !!state.paused?.includes(accountId(provider));
}
function validEffort(value: unknown): value is ClaudeEffort {
  return value === 'low' || value === 'medium' || value === 'high';
}
function selectionValid(state: State, value: ModelSelection | null): boolean {
  return (
    !!value &&
    providers.includes(value.provider) &&
    !paused(state, value.provider) &&
    !!state.providers[value.provider]?.models.includes(value.model)
  );
}

// A sound everyday model for each other provider, newest first in its list.
const compatibleDefaults: Partial<Record<ProviderId, RegExp[]>> = {
  groq: [/llama-4-maverick/, /gpt-oss-120b/, /llama-3\.3-70b/],
  openrouter: [
    /^anthropic\/claude-sonnet/,
    /^google\/gemini-[\d.]+-flash$/,
    /^openai\/gpt-[\d.]+-mini$/,
  ],
  mistral: [
    /^mistral-medium-latest$/,
    /^mistral-large-latest$/,
    /^mistral-small-latest$/,
  ],
  deepseek: [/^deepseek-chat$/],
  vercel: [
    /^anthropic\/claude-sonnet/,
    /^openai\/gpt-[\d.]+$/,
    /^google\/gemini-[\d.]+-pro$/,
  ],
  'vercel-pass': [
    /^zai\/glm-5\.3$/,
    /^moonshotai\/kimi-k3$/,
    /^deepseek\/deepseek/,
  ],
  'vercel-zdr': [
    /^anthropic\/claude-sonnet/,
    /^openai\/gpt-[\d.]+$/,
    /^google\/gemini-[\d.]+-pro$/,
  ],
  // Sonnet answers case questions well at a fraction of Opus's price.
  anthropic: [/^claude-sonnet-/, /^claude-opus-/, /^claude-haiku-/],
};
function preferredTextModel(provider: ProviderId, models: string[]) {
  if (!models.length) return '';
  const preferences = compatibleDefaults[provider];
  if (preferences) {
    const sorted = [...models].sort((a, b) => b.localeCompare(a));
    for (const pattern of preferences) {
      const found = sorted.find(id => pattern.test(id));
      if (found) return found;
    }
    return models[0];
  }
  if (provider === 'gemini') {
    if (models.includes('gemini-pro-latest')) return 'gemini-pro-latest';
    const ranked: {
      id: string;
      major: number;
      minor: number;
      pro: number;
    }[] = [];
    for (const id of models) {
      const match = /^gemini-(\d+)(?:\.(\d+))?-(pro|flash)(?:-latest)?$/.exec(
        id
      );
      if (match)
        ranked.push({
          id,
          major: Number(match[1]),
          minor: Number(match[2] ?? 0),
          pro: match[3] === 'pro' ? 1 : 0,
        });
    }
    ranked.sort(
      (a, b) =>
        b.major - a.major ||
        b.minor - a.minor ||
        b.pro - a.pro ||
        a.id.localeCompare(b.id)
    );
    return (
      ranked[0]?.id ||
      ['gemini-flash-latest', 'gemini-2.5-flash'].find(id =>
        models.includes(id)
      ) ||
      models[0]
    );
  }
  const ranked: {
    id: string;
    major: number;
    minor: number;
    tier: number;
  }[] = [];
  for (const id of models) {
    const match =
      /^gpt-(\d+)(?:\.(\d+))?(?:-(mini|nano|luna|terra|sol))?(?:-\d{4}-\d{2}-\d{2})?$/.exec(
        id
      );
    // Chat answers are what counsel reads, so the default is the middle size
    // (terra, mini) of the newest family: close to the largest model's
    // answers at a fraction of its price. The largest stays one click away.
    if (match)
      ranked.push({
        id,
        major: Number(match[1]),
        minor: Number(match[2] ?? 0),
        tier: /nano|luna/.test(match[3] ?? '')
          ? 0
          : /mini|terra/.test(match[3] ?? '')
            ? 2
            : 1,
      });
  }
  ranked.sort(
    (a, b) =>
      b.major - a.major ||
      b.minor - a.minor ||
      b.tier - a.tier ||
      a.id.localeCompare(b.id)
  );
  return (
    ranked[0]?.id ||
    ['gpt-5-mini', 'gpt-4.1-mini', 'gpt-4o-mini'].find(id =>
      models.includes(id)
    ) ||
    models[0]
  );
}

// Pick a starting model once. A refresh or disconnect must never move an
// existing assignment to another account, billing route or retention policy.
function chooseDefault(state: State) {
  if (!providers.some(id => state.providers[id]?.models.length)) {
    state.defaultModel = null;
    state.botModel = null;
    return;
  }
  if (state.defaultModel) return;
  for (const provider of providers) {
    if (paused(state, provider)) continue;
    const models = state.providers[provider]?.models;
    if (!models?.length) continue;
    const model = preferredTextModel(provider, models);
    if (model) {
      state.defaultModel = { provider, model };
      return;
    }
  }
}

function savedSelection(value: ModelSelection | null | undefined) {
  return value &&
    providers.includes(value.provider) &&
    validModelId(value.model)
    ? { provider: value.provider, model: value.model }
    : null;
}

function readState(file: string): State {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (
      data.version !== 1 ||
      !data.providers ||
      typeof data.providers !== 'object'
    )
      throw new Error();
    const state: State = {
      providers: {},
      paused: providers.filter(
        id => Array.isArray(data.paused) && data.paused.includes(id)
      ),
      ...(validEffort(data.claudeEffort)
        ? { claudeEffort: data.claudeEffort }
        : {}),
      defaultModel: savedSelection(data.defaultModel),
      botModel: savedSelection(
        data.botModel === undefined ? data.defaultModel : data.botModel
      ),
    };
    for (const provider of providers) {
      const item = data.providers[provider];
      if (item === undefined) continue;
      // One provider's entry that this version cannot use (saved by another
      // build, say) reads as not connected; the other providers still load.
      const models = Array.isArray(item?.models)
        ? item.models.filter(validModelId)
        : [];
      if (
        !item ||
        typeof item.ciphertext !== 'string' ||
        !/^[A-Za-z0-9+/]+=*$/.test(item.ciphertext) ||
        !models.length
      )
        continue;
      state.providers[provider] = {
        ciphertext: item.ciphertext,
        models,
        mediaModels: Array.isArray(item.mediaModels)
          ? item.mediaModels.filter(validModelId)
          : undefined,
        ...(typeof item.account === 'string' && item.account.length <= 320
          ? { account: item.account }
          : {}),
      };
    }
    return withSessionConnections(file, state);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return withSessionConnections(file, {
        providers: {},
        defaultModel: null,
        botModel: null,
      });
    throw new ModelError(
      'Could not read saved model settings. Check access to the Ordin profile.'
    );
  }
}
function withSessionConnections(file: string, state: State): State {
  const session = sessionConnections.get(path.resolve(file));
  for (const provider of providers) {
    const item = session?.[provider];
    if (item)
      state.providers[provider] = {
        ciphertext: '',
        models: [...item.models],
        mediaModels: item.mediaModels && [...item.mediaModels],
        sessionKey: item.key,
        ...(item.account ? { account: item.account } : {}),
      };
  }
  chooseDefault(state);
  return state;
}
function publicState(state: State, keysRemembered = true): ModelSettings {
  const connection = (id: ProviderId) => {
    const item = state.providers[id];
    if (item && paused(state, id))
      return {
        connected: true,
        paused: true,
        models: [],
        mediaModels: [],
        sessionOnly: !!item.sessionKey,
        account: item.account,
      };
    return {
      connected: !!item,
      models: [...(item?.models ?? [])],
      mediaModels: [...(item?.mediaModels ?? [])],
      ...(item?.models.length
        ? { recommendedModel: preferredTextModel(id, item.models) }
        : {}),
      ...(item?.sessionKey ? { sessionOnly: true } : {}),
      ...(item?.account ? { account: item.account } : {}),
    };
  };
  return {
    keysRemembered,
    ...(state.claudeEffort ? { claudeEffort: state.claudeEffort } : {}),
    providers: Object.fromEntries(
      providers.map(id => [id, connection(id)])
    ) as ModelSettings['providers'],
    defaultModel: state.defaultModel && {
      provider: state.defaultModel.provider,
      model: state.defaultModel.model,
    },
    botModel: state.botModel && {
      provider: state.botModel.provider,
      model: state.botModel.model,
    },
  };
}

// Main-process operations resolve the key only while making a provider request.
export function savedEvidenceModels(file: string) {
  const state = readState(file);
  const models: string[] = [];
  let connected = false;
  let complete = true;
  for (const provider of providers) {
    const connection = state.providers[provider];
    if (!connection || paused(state, provider)) continue;
    connected = true;
    complete &&= !!connection.mediaModels;
    // Chat models that read images count too: a media list saved under older
    // rules may lack a model the vision rules now accept.
    const catalog = [
      ...new Set([
        ...(connection.mediaModels ?? []),
        ...(provider === 'openai' ||
        provider === 'gemini' ||
        provider === 'anthropic'
          ? connection.models
          : []),
      ]),
    ];
    for (const model of catalog) {
      if (
        isProviderVisionModel(provider, model) ||
        isProviderTranscriptionModel(provider, model)
      )
        models.push(encodeEvidenceModel({ provider, model }));
    }
  }
  return {
    connected,
    complete: connected && complete,
    models: [...new Set(models)].sort(),
  };
}
export function savedProviderKey(
  file: string,
  vault: Vault,
  provider: ProviderId
) {
  const state = readState(file);
  if (paused(state, provider))
    throw new ModelError(
      'Resume the account in Settings → Models → Connections.'
    );
  const connection = state.providers[provider];
  if (!connection)
    throw new ModelError('Connect this provider in Model settings first.');
  return unlockConnection(connection, vault);
}
function unlockConnection(connection: Connection, vault: Vault) {
  if (connection.sessionKey) return connection.sessionKey;
  if (!vault.isEncryptionAvailable())
    throw new ModelError(
      'Ordin cannot open your saved key right now. Add your key again in Settings → Models.'
    );
  try {
    return vault.decryptString(Buffer.from(connection.ciphertext, 'base64'));
  } catch {
    throw new ModelError(
      'Could not unlock the saved key. Reconnect this provider in Model settings.'
    );
  }
}
function save(file: string, state: State, keysRemembered = true) {
  chooseDefault(state);
  const session: Partial<Record<ProviderId, SessionConnection>> = {};
  const stored: State['providers'] = {};
  for (const provider of providers) {
    const item = state.providers[provider];
    if (item?.sessionKey) {
      session[provider] = {
        key: item.sessionKey,
        models: [...item.models],
        mediaModels: item.mediaModels && [...item.mediaModels],
        ...(item.account ? { account: item.account } : {}),
      };
      continue;
    }
    if (item)
      stored[provider] = {
        ciphertext: item.ciphertext,
        models: item.models,
        mediaModels: item.mediaModels,
        ...(item.account ? { account: item.account } : {}),
      };
  }
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(
      temp,
      JSON.stringify({ version: 1, ...state, providers: stored }),
      { flag: 'wx', mode: 0o600 }
    );
    renameSync(temp, file);
  } catch {
    throw new ModelError(
      'Could not save model settings. Check access to the Ordin profile.'
    );
  } finally {
    rmSync(temp, { force: true });
  }
  // Session keys change only once the rest of the settings are saved.
  const current = sessionStore(file);
  for (const provider of providers) {
    const item = session[provider];
    if (item) current[provider] = item;
    else delete current[provider];
  }
  return publicState(state, keysRemembered);
}
export async function modelResult<T>(
  operation: () => Promise<T> | T
): Promise<ModelResult<T>> {
  try {
    return { ok: true, value: await operation() };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof ModelError
          ? error.message
          : 'Could not complete the model request. Try again.',
    };
  }
}

/**
 * Vercel AI Gateway is one key with two model lists: every model, and the
 * models with a zero-data-retention route. Both lists are stored as their own
 * provider with the same protected key, so every model menu offers them
 * separately.
 */
async function saveGateway(
  state: State,
  key: string,
  transport: Transport,
  secret: Pick<Connection, 'ciphertext' | 'sessionKey'>
) {
  const catalog = await discoverGatewayModels(transport, key);
  state.providers.vercel = { ...secret, ...gatewayLists(catalog, false) };
  const zdr = gatewayLists(catalog, true);
  if (zdr.models.length) state.providers['vercel-zdr'] = { ...secret, ...zdr };
  else delete state.providers['vercel-zdr'];
  const pass = gatewayLists(catalog, 'pass');
  if (pass.models.length)
    state.providers['vercel-pass'] = { ...secret, ...pass };
  else delete state.providers['vercel-pass'];
}

export function createModelService(
  file: string,
  vault: Vault,
  transport: Transport
): ModelBridge & {
  cancelAll(): void;
  connectChatGpt(
    credential: ChatGptCredential
  ): Promise<ModelResult<ModelSettings>>;
  chatGptRegistration(): SavedRegistration | undefined;
} {
  const active = new Map<string, AbortController>();
  // Serialize settings mutations so a slow model-list request cannot resurrect a disconnected key.
  let pending = Promise.resolve();
  function mutate(operation: (state: State) => Promise<void> | void) {
    const result = pending.then(() =>
      modelResult(async () => {
        const state = readState(file);
        await operation(state);
        return save(file, state, vault.isEncryptionAvailable());
      })
    );
    pending = result.then(() => {});
    return result;
  }
  /** Encrypts a secret, or keeps it in memory where nothing can protect it. */
  function protectSecret(
    secret: string
  ): Pick<Connection, 'ciphertext' | 'sessionKey'> {
    if (!vault.isEncryptionAvailable())
      return { ciphertext: '', sessionKey: secret };
    try {
      return { ciphertext: vault.encryptString(secret).toString('base64') };
    } catch {
      throw new ModelError(
        'Could not protect the key using system credential storage.'
      );
    }
  }
  // One refresh at a time: ChatGPT rotates the refresh token on each use.
  let refreshing: Promise<string> | undefined;
  async function chatGptToken(): Promise<string> {
    const state = readState(file);
    const saved = parseCredential(credential(state, 'chatgpt').key);
    if (!needsRefresh(saved)) return saved.access_token;
    refreshing ??= (async () => {
      try {
        const next = await refreshCredential(saved, transport);
        await mutate(current => {
          const item = current.providers.chatgpt;
          if (!item) throw new ModelError('ChatGPT was disconnected.');
          const kept = protectSecret(JSON.stringify(next));
          item.ciphertext = kept.ciphertext;
          if (kept.sessionKey) item.sessionKey = kept.sessionKey;
          else delete item.sessionKey;
        }).then(result => {
          if (!result.ok) throw new ModelError(result.error);
        });
        return next.access_token;
      } finally {
        refreshing = undefined;
      }
    })();
    return refreshing;
  }
  const registrationFile = path.join(
    path.dirname(file),
    'chatgpt-registration.json'
  );
  function rememberRegistration(value: ChatGptCredential) {
    const registration: SavedRegistration = {
      client_id: value.client_id,
      subject: value.subject,
      ...(value.email ? { email: value.email } : {}),
    };
    try {
      writeFileSync(registrationFile, JSON.stringify(registration), {
        mode: 0o600,
      });
    } catch {
      // The next sign-in registers again.
    }
  }
  function credential(state: State, provider: ProviderId) {
    providerId(provider);
    const connection = state.providers[provider];
    if (!connection)
      throw new ModelError('Connect this provider in Model settings first.');
    return { connection, key: unlockConnection(connection, vault) };
  }
  return {
    chatGptRegistration: () => {
      try {
        const value = JSON.parse(readFileSync(registrationFile, 'utf8'));
        if (
          typeof value.client_id === 'string' &&
          typeof value.subject === 'string'
        )
          return value as SavedRegistration;
      } catch {
        // None yet.
      }
      return undefined;
    },
    connectChatGpt: value =>
      mutate(async state => {
        const models = await chatGptModels(value.access_token, transport);
        state.providers.chatgpt = {
          models,
          mediaModels: [],
          ...(value.email ? { account: value.email } : {}),
          ...protectSecret(JSON.stringify(value)),
        };
        rememberRegistration(value);
      }),
    getSettings: () =>
      modelResult(() =>
        publicState(readState(file), vault.isEncryptionAvailable())
      ),
    connect: (provider, input) =>
      mutate(async state => {
        providerId(provider);
        if (provider === 'chatgpt')
          throw new ModelError(
            'Choose Continue with ChatGPT to connect your plan.'
          );
        if (
          typeof input !== 'string' ||
          !/^[\x21-\x7e]{1,4096}$/.test(input.trim())
        )
          throw new ModelError('Enter a valid API key.');
        const key = input.trim();
        // Without protected storage (for example Linux with no running
        // keyring), keep the key in memory for this session only. It is never
        // written to disk unencrypted.
        const protect = (): Pick<Connection, 'ciphertext' | 'sessionKey'> => {
          if (!vault.isEncryptionAvailable())
            return { ciphertext: '', sessionKey: key };
          try {
            return { ciphertext: vault.encryptString(key).toString('base64') };
          } catch {
            throw new ModelError(
              'Could not protect the key using system credential storage.'
            );
          }
        };
        if (isGatewayProvider(provider)) {
          await saveGateway(state, key, transport, protect());
          return;
        }
        let mediaModels: string[] | undefined;
        const models = await discoverModels(provider, key, transport, ids => {
          mediaModels = ids.filter(
            id =>
              isProviderVisionModel(provider, id) ||
              isProviderTranscriptionModel(provider, id)
          );
        });
        state.providers[provider] = { models, mediaModels, ...protect() };
      }),
    refresh: async provider => {
      if (provider === 'chatgpt') {
        // The token is renewed first: renewal saves settings itself.
        let token: string;
        try {
          token = await chatGptToken();
        } catch (error) {
          return {
            ok: false as const,
            error:
              error instanceof ModelError
                ? error.message
                : 'ChatGPT could not be reached.',
          };
        }
        return mutate(async state => {
          const { connection } = credential(state, 'chatgpt');
          connection.models = await chatGptModels(token, transport);
        });
      }
      return mutate(async state => {
        if (isGatewayProvider(provider)) {
          // Either list refreshes both from the one saved key.
          const { key, connection } = credential(state, 'vercel');
          await saveGateway(state, key, transport, {
            ciphertext: connection.ciphertext,
            ...(connection.sessionKey
              ? { sessionKey: connection.sessionKey }
              : {}),
          });
          return;
        }
        const { key, connection } = credential(state, provider);
        connection.models = await discoverModels(
          provider,
          key,
          transport,
          ids => {
            connection.mediaModels = ids.filter(
              id =>
                isProviderVisionModel(provider, id) ||
                isProviderTranscriptionModel(provider, id)
            );
          }
        );
      });
    },
    disconnect: provider =>
      mutate(async state => {
        providerId(provider);
        if (provider === 'chatgpt' && state.providers.chatgpt) {
          try {
            const saved = parseCredential(credential(state, 'chatgpt').key);
            await revokeCredential(saved, transport);
          } catch {
            // Signing out on this computer still goes ahead.
          }
        }
        state.paused = state.paused?.filter(id => id !== accountId(provider));
        delete state.providers[provider];
        if (isGatewayProvider(provider)) {
          delete state.providers.vercel;
          delete state.providers['vercel-zdr'];
          delete state.providers['vercel-pass'];
        }
      }),
    setPaused: (provider, stop) =>
      mutate(state => {
        providerId(provider);
        const account = accountId(provider);
        if (!state.providers[account] || typeof stop !== 'boolean')
          throw new ModelError('Choose a connected account.');
        state.paused = (state.paused ?? []).filter(id => id !== account);
        if (stop) state.paused.push(account);
      }),
    setClaudeEffort: effort =>
      mutate(state => {
        if (effort === null) delete state.claudeEffort;
        else if (validEffort(effort)) state.claudeEffort = effort;
        else throw new ModelError('Choose an available reasoning level.');
      }),
    setDefault: selection =>
      mutate(state => {
        if (!selectionValid(state, selection))
          throw new ModelError('Choose a model from a connected provider.');
        state.defaultModel = {
          provider: selection.provider,
          model: selection.model,
        };
      }),
    setBotModel: selection =>
      mutate(state => {
        if (selection === null) {
          state.botModel = null;
          return;
        }
        if (!selectionValid(state, selection))
          throw new ModelError('Choose a model from a connected provider.');
        state.botModel = {
          provider: selection.provider,
          model: selection.model,
        };
      }),
    cancel: requestId =>
      modelResult(() => {
        const controller = active.get(requestId);
        if (!controller) return false;
        controller.abort();
        return true;
      }),
    cancelAll: () => {
      for (const controller of active.values()) controller.abort();
    },
    send: (selection, input, requestId = randomUUID(), options) =>
      modelResult(async () => {
        if (
          typeof requestId !== 'string' ||
          !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(requestId) ||
          active.has(requestId)
        )
          throw new ModelError('This request is invalid or already running.');
        const state = readState(file);
        if (!selectionValid(state, selection))
          throw new ModelError('Choose a model from a connected provider.');
        const messages = normalizeMessages(input);
        const key =
          selection.provider === 'chatgpt'
            ? await chatGptToken()
            : credential(state, selection.provider).key;
        const controller = new AbortController();
        active.set(requestId, controller);
        try {
          const reply = await sendMessages(
            selection,
            key,
            messages,
            transport,
            controller.signal,
            options,
            state.claudeEffort
          );
          controller.signal.throwIfAborted();
          return reply;
        } catch (error) {
          if (controller.signal.aborted)
            throw new ModelError('Response stopped.');
          throw error;
        } finally {
          active.delete(requestId);
        }
      }),
  };
}
