import {
  isGatewayProvider,
  isProviderId,
  type ProviderId,
} from '@affine/electron/ordin-models';

// Model menus show a short list: providers return every raw API id, including
// dated snapshots and specialty variants a lawyer never needs to choose. The
// stored ids never change; this only decides what a menu offers and in what
// order.

const dated =
  /-(?:\d{8}|\d{4}-\d{2}-\d{2}|\d{2}-\d{4}|\d{4}|\d{3})(?:-preview)?$|-preview-\d{2}-\d{2}$|-exp-\d{4}$/;
const specialty =
  /-(?:healthcare|medical|clinical|finance|financial|education|edu|gov|government)(?:-|$)/;

export function isAliasModel(id: string) {
  // OpenRouter's routing variants ("~vendor/latest", ":free", ":batch").
  if (/^~|:[\w-]+$/.test(id)) return true;
  const name = id.slice(id.indexOf('/') + 1);
  return dated.test(name) || specialty.test(name);
}

// On OpenRouter the menus offer the main makers' models, ranked as their own
// providers rank them, and timed speech models; the rest of its several
// hundred models stay out of the menus unless already chosen. Vercel AI
// Gateway's two lists are ranked the same way but offered in full, the other
// makers' models after the main ones.
const routedSpeech =
  /^(?:openai\/whisper|openai\/gpt-[\w.-]*transcribe|mistral(?:ai)?\/voxtral|elevenlabs\/scribe|assemblyai\/universal)/;
function routed(provider: ProviderId) {
  return provider === 'openrouter' || isGatewayProvider(provider);
}
function routedRank(id: string): Rank {
  const slash = id.indexOf('/');
  const maker = id.slice(0, slash);
  const name = id.slice(slash + 1);
  if (routedSpeech.test(id))
    return [2, 0, 0, /whisper-large-v3$|voxtral-small/.test(id) ? 0 : 1];
  const own: ProviderId | undefined =
    maker === 'openai'
      ? 'openai'
      : maker === 'anthropic'
        ? 'anthropic'
        : maker === 'google'
          ? 'gemini'
          : undefined;
  if (!own) return [3, 0, 0, 0];
  const ranked = rank(
    own,
    maker === 'anthropic' ? name.replace(/\./g, '-') : name
  );
  return ranked[0] >= 2 ? [3, 0, 0, 0] : ranked;
}

type Rank = [group: number, major: number, minor: number, tier: number];

function variantTier(rest: string) {
  if (!rest) return 0;
  // OpenAI's named sizes: sol is the main model, terra the middle one and
  // luna the small, fast one. Astra, the largest, costs four times sol, so it
  // stays in Settings rather than the chat picker.
  if (/^sol(?:-|$)/.test(rest)) return 0;
  if (/(?:^|-)nano(?:-|$)/.test(rest)) return 3;
  if (/(?:^|-)(?:mini|lite|luna)(?:-|$)/.test(rest)) return 2;
  return 1;
}

function rank(provider: ProviderId, id: string): Rank {
  if (routed(provider)) return routedRank(id);
  if (provider === 'anthropic') {
    // Sonnet is Claude's everyday model and Haiku its fast, low-cost one;
    // Opus and Fable stay in Settings for counsel who want them.
    const claude =
      /^claude-(sonnet|opus|fable|haiku)-(\d+)(?:-(\d))?(?:-|$)/.exec(id);
    if (claude)
      return [
        0,
        -Number(claude[2]),
        -Number(claude[3] ?? 0),
        { sonnet: 0, opus: 1, fable: 1, haiku: 2 }[
          claude[1] as 'sonnet' | 'opus' | 'fable' | 'haiku'
        ],
      ];
    return [2, 0, 0, 0];
  }
  if (provider === 'gemini') {
    const latest = /^gemini-(pro|flash|flash-lite)-latest$/.exec(id);
    if (latest)
      return [0, 0, 0, ['pro', 'flash', 'flash-lite'].indexOf(latest[1])];
    const versioned = /^gemini-(\d+)(?:\.(\d+))?-(.+)$/.exec(id);
    if (versioned) {
      const rest = versioned[3];
      const tier = /^pro(?:-|$)/.test(rest)
        ? 0
        : /^flash-lite(?:-|$)/.test(rest)
          ? 2
          : /^flash(?:-|$)/.test(rest)
            ? 1
            : 3;
      return [1, -Number(versioned[1]), -Number(versioned[2] ?? 0), tier];
    }
    return [2, 0, 0, 0];
  }
  const gpt = /^(?:chat)?gpt-(\d+)(?:\.(\d+))?(o)?(.*)$/.exec(id);
  if (gpt) {
    const minor = gpt[3] ? 0.5 : Number(gpt[2] ?? 0);
    return [0, -Number(gpt[1]), -minor, variantTier(gpt[4].replace(/^-/, ''))];
  }
  const reasoning = /^o(\d+)(.*)$/.exec(id);
  if (reasoning)
    return [
      1,
      -Number(reasoning[1]),
      0,
      variantTier(reasoning[2].replace(/^-/, '')),
    ];
  return [2, 0, 0, 0];
}

function compare(provider: ProviderId) {
  return (a: string, b: string) => {
    const left = rank(provider, a);
    const right = rank(provider, b);
    for (let i = 0; i < left.length; i++)
      if (left[i] !== right[i]) return left[i] - right[i];
    return a.length - b.length || a.localeCompare(b);
  };
}

/**
 * The ids a model menu offers for one provider: newest families first, without
 * dated snapshots or specialty variants. Ids in `keep` (the current selection
 * and the recommended model) always stay listed.
 */
export function menuModels(
  provider: ProviderId,
  ids: readonly string[],
  keep: readonly (string | undefined | null)[] = []
) {
  const unique = [...new Set(ids)];
  const kept = new Set(keep.filter((id): id is string => !!id));
  // Both gateway lists are shown whole: the ZDR list exists to be read.
  const short = isGatewayProvider(provider)
    ? unique
    : unique.filter(
        id =>
          kept.has(id) ||
          (!isAliasModel(id) &&
            (provider !== 'openrouter' || routedRank(id)[0] < 3))
      );
  return (short.length ? short : unique).sort(compare(provider));
}

/**
 * The two or three models a lawyer chooses between while chatting: the
 * newest main model and its faster small version from the newest family,
 * plus any id in `keep`. Every other model stays available in Model settings.
 */
export function essentialModels(
  provider: ProviderId,
  ids: readonly string[],
  keep: readonly (string | undefined | null)[] = []
) {
  // The Token Pass list is short and every model on it is covered: show all.
  if (provider === 'vercel-pass') return menuModels(provider, ids, keep);
  const kept = new Set(keep.filter((id): id is string => !!id));
  const picked = new Map<number, string>();
  for (const id of menuModels(provider, ids, keep)) {
    const [group, , , tier] = rank(provider, id);
    // Newest first: the first main (0) and small (gemini flash 1, mini 2)
    // model of the leading family is the newest of its kind.
    const kind =
      provider === 'gemini'
        ? tier <= 1
          ? tier
          : -1
        : tier === 0
          ? 0
          : tier === 2
            ? 1
            : -1;
    if (group !== 0 && !(provider === 'gemini' && group === 1)) continue;
    if (kind >= 0 && !picked.has(kind) && !id.endsWith('latest'))
      picked.set(kind, id);
  }
  const chosen = new Set([...picked.values(), ...kept]);
  return menuModels(provider, ids, keep).filter(id => chosen.has(id));
}

/** "faster" for the small model of a family, for menu labels. */
export function isFastModel(provider: ProviderId, id: string) {
  const tier = rank(provider, id)[3];
  return provider === 'gemini' ? tier >= 1 : tier >= 2;
}

export function modelOptionLabel(id: string, recommended?: string | null) {
  return id === recommended ? id + ' (Recommended)' : id;
}

/** The model to suggest when the main process did not name one. */
export function recommendedModel(
  provider: ProviderId,
  connection: { models: readonly string[]; recommendedModel?: string }
) {
  if (
    connection.recommendedModel &&
    connection.models.includes(connection.recommendedModel)
  )
    return connection.recommendedModel;
  return menuModels(provider, connection.models)[0];
}

function evidenceSelection(id: string): {
  provider: ProviderId;
  model: string;
} {
  const separator = id.indexOf(':');
  const provider = separator > 0 ? id.slice(0, separator) : '';
  return isProviderId(provider)
    ? { provider, model: id.slice(separator + 1) }
    : { provider: 'openai', model: id };
}

/**
 * Evidence model ids are stored as `provider:model`. Returns the short menu
 * grouped by provider, keeping each option's stored id as its value.
 */
export function evidenceMenu(
  ids: readonly string[],
  keep: readonly (string | undefined | null)[] = []
) {
  const grouped = new Map<ProviderId, Map<string, string>>();
  for (const id of ids) {
    const { provider, model } = evidenceSelection(id);
    const models = grouped.get(provider) ?? new Map<string, string>();
    models.set(model, id);
    grouped.set(provider, models);
  }
  const kept = new Set(keep.filter((id): id is string => !!id));
  return [...grouped.entries()].map(([provider, models]) => {
    const keepModels = [...models].filter(([, id]) => kept.has(id));
    return {
      provider,
      options: menuModels(
        provider,
        [...models.keys()],
        keepModels.map(([model]) => model)
      ).map(model => ({ id: models.get(model) ?? model, model })),
    };
  });
}

/**
 * The few models a settings menu shows before "All models…": the newest main
 * and faster model of each family, plus any id in `keep`. On a gateway this
 * is done per maker (Anthropic, OpenAI, Google) so its hundreds of models
 * still read as a short choice. Falls back to the first few menu models when
 * no family is recognised (speech models, say).
 */
export function shortModels(
  provider: ProviderId,
  ids: readonly string[],
  keep: readonly (string | undefined | null)[] = [],
  fallback = 3
) {
  const ordered = menuModels(provider, ids, keep);
  if (provider === 'vercel-pass') return ordered;
  const kept = keep.filter((id): id is string => !!id && ids.includes(id));
  const picked = new Set<string>(kept);
  let found = 0;
  if (routed(provider)) {
    for (const [maker, own] of [
      ['anthropic', 'anthropic'],
      ['openai', 'openai'],
      ['google', 'gemini'],
    ] as const) {
      const names = new Map<string, string>();
      for (const id of ids) {
        if (!id.startsWith(maker + '/')) continue;
        const name = id.slice(maker.length + 1);
        names.set(maker === 'anthropic' ? name.replace(/\./g, '-') : name, id);
      }
      for (const name of essentialModels(own, [...names.keys()])) {
        picked.add(names.get(name) ?? name);
        found++;
      }
    }
  } else {
    for (const id of essentialModels(provider, ids)) {
      picked.add(id);
      found++;
    }
  }
  if (!found) for (const id of ordered.slice(0, fallback)) picked.add(id);
  return ordered.filter(id => picked.has(id));
}

/**
 * A short name for a model: "gpt-6.2-sol" reads "GPT 6.2 Sol",
 * "claude-opus-5-5" reads "Claude Opus 5.5".
 */
export function shortModelName(id: string) {
  const base = (id.split('/').pop() ?? id).replace(
    /[-_@](?:\d{8}|\d{4}-\d{2}-\d{2}|latest)$/i,
    ''
  );
  const words: string[] = [];
  for (const word of base.split(/[-_\s:]+/).filter(Boolean)) {
    const previous = words[words.length - 1];
    if (previous && /^\d+(?:\.\d+)?$/.test(previous) && /^\d+$/.test(word))
      words[words.length - 1] = previous + '.' + word;
    else if (/^(?:gpt|glm|o\d)/i.test(word)) words.push(word.toUpperCase());
    else if (/^\d/.test(word)) words.push(word);
    else words.push(word.charAt(0).toUpperCase() + word.slice(1));
  }
  const name = words.join(' ');
  return name.length > 24 ? name.slice(0, 23) + '…' : name;
}
