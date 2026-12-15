import type {
  ResearchBot,
  ResearchPortalSessionStatus,
  ResearchProvider,
} from '@affine/electron/ordin-research';
import { providerFor } from '@affine/electron/ordin-research';

import { sourceBot } from '../agents/directory';
import type { Bot } from '../workspace-state';
import { sanitizeResearchText } from './research-handoff';
import { detectJurisdictionMentions } from './research-plan';

export type ResearchPortalStatuses = Partial<
  Record<ResearchProvider, ResearchPortalSessionStatus>
>;

export type ChatResearchIntent = {
  research: boolean;
  namedProvider?: ResearchProvider;
  reason?: string;
};

const researchAction =
  /\b(?:research|find|search(?:\s+for)?|look\s+up|pull\s+up|check|analy[sz]e|investigate)\b/i;
const legalObject =
  /\b(?:case\s*law|cases|authority|authorities|statute|statutes|the\s+law|legal issue|issue|precedent|keycite|shepard(?:ize|izing)?|suppression|suppress|admissib(?:ility|le)|elements?|miranda|brady|giglio|fourth amendment|fifth amendment|sixth amendment|confrontation|hearsay|due process|ineffective assistance|probable cause|terry stop|warrantless|voluntariness|custodial interrogation)\b/i;
const directLegalCheck =
  /^(?:please\s+)?(?:can|could|would|should)?\s*(?:we\s+)?(?:check|analyze|research)\s+(?:whether|if|the)\b/i;
const discoveryScope =
  /\b(?:in|within|inside)\s+(?:the\s+)?(?:police report|discovery|case file|case record|exhibit|body\s*-?\s*cam|video|audio|recording|transcript|interview|photo|image|pdf|report)\b/i;
const externalAuthorityScope =
  /\b(?:case\s*law|cases?|authority|authorities|statute|statutes|the\s+law|legal\s+research|precedent|keycite|shepard(?:ize|izing)?|westlaw|lexis(?:nexis|\+)?|court\s*listener|(?:legal library [12]|next portal|plus portal)|public opinions|public research)\b/i;

export function namedResearchProvider(
  text: string
): ResearchProvider | undefined {
  if (
    /\b(?:without|no|avoid|skip|do not use|don't use) (?:any )?(?:Westlaw|Lexis|CourtListener|legal tools?|subscriptions?|paid|portals?)|\b(?:web|open web|public sources?) only\b/i.test(
      text
    )
  )
    return;
  if (
    /\b(?:lexis(?:nexis|\+)?|legal library 2|plus portal)(?![\p{L}\p{N}])/iu.test(
      text
    )
  )
    return 'lexis';
  if (/\b(?:westlaw|legal library 1|next portal)\b/i.test(text))
    return 'westlaw';
  if (
    /\b(?:court\s*listener|public opinions|public research|free research)\b/i.test(
      text
    )
  )
    return 'courtlistener';
  return undefined;
}

// Legal terms often form part of an exhibit title. Asking for a factual
// comparison of records should not launch a public search.
export function asksAboutRecord(prompt: string) {
  return (
    /\b(?:affidavit|order on|suppression order|motion to|hearing notice|report|body[ -]?cam(?:era)?|transcript|interview|recording|case files?|exhibits?|discovery|pdf|brady (?:list|notice)|giglio (?:list|notice))\b/i.test(
      prompt
    ) &&
    /\b(?:compare|contrast|quote|summari[sz]e|who|when|where|time|date|timestamp|what (?:did|does|was|is)|inconsisten\w*|discrepanc\w*|cite both|cite each|find (?:where|the (?:page|time|date)))\b/i.test(
      prompt
    ) &&
    !/\b(?:research|case\s*law|precedent|legal (?:issue|analysis|authority|standard|basis|test)|the law|constitutional|authorit(?:y|ies)|statutes?|cases|online|web|docket|court website|grounds for|under (?:the |[a-z]+ law)|should|can (?:we|i)|could (?:we|i)|admissib(?:le|ility)|inadmissible|(?:be|was) suppressed|violation of|elements of)\b/i.test(
      prompt
    ) &&
    !namedResearchProvider(prompt)
  );
}

export function detectChatResearchIntent(text: string): ChatResearchIntent {
  const prompt = text.trim();
  if (!prompt || asksAboutRecord(prompt)) return { research: false };
  if (
    /\b(?:draft|write|prepare|create)\b/i.test(prompt) &&
    /\b(?:motion|memorandum|memo|cross[-\s]?examination|argument)\b/i.test(
      prompt
    )
  )
    return { research: false };
  const namedProvider = namedResearchProvider(prompt);
  if (
    discoveryScope.test(prompt) &&
    !externalAuthorityScope.test(prompt) &&
    !namedProvider
  )
    return { research: false };
  const action = researchAction.test(prompt);
  const legal = legalObject.test(prompt);
  const elementsQuestion =
    /\bwhat\s+(?:are|is)\s+the\s+elements?\b/i.test(prompt) ||
    /\belements?\s+(?:of|for)\s+(?:the\s+)?(?:charge|offense|crime)\b/i.test(
      prompt
    );
  const admissibilityQuestion =
    /\b(?:can|could|should|is|was)\b[^.?!\n]{0,180}\b(?:suppress(?:ed|ion)?|admissible|admissibility)\b/i.test(
      prompt
    ) &&
    /\b(?:law|authority|case|statute|constitutional|miranda|fourth amendment)\b/i.test(
      prompt
    );
  if ((action && legal) || elementsQuestion || admissibilityQuestion)
    return {
      research: true,
      ...(namedProvider ? { namedProvider } : {}),
      reason: elementsQuestion
        ? 'elements research'
        : admissibilityQuestion
          ? 'admissibility or suppression research'
          : 'legal research request',
    };
  if (
    namedProvider &&
    action &&
    /\b(?:research|case|law|statute|authority)\b/i.test(prompt)
  )
    return { research: true, namedProvider, reason: 'named research source' };
  if (directLegalCheck.test(prompt) && legal)
    return {
      research: true,
      ...(namedProvider ? { namedProvider } : {}),
      reason: 'legal issue analysis',
    };
  return { research: false, ...(namedProvider ? { namedProvider } : {}) };
}

function outwardSanitizedQuery(
  text: string,
  sensitiveTerms: string[],
  limit = 720
) {
  return sanitizeResearchText(text, sensitiveTerms, limit)
    .replace(/\[name\]/g, '')
    .replace(/\[location\]/g, 'the location')
    .replace(/\[identifier\]/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .trim();
}

export function directResearchQuery(
  text: string,
  sensitiveTerms: string[] = []
) {
  let query = text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:use\s+(?:westlaw|lexis(?:nexis|\+)?|court\s*listener|(?:legal library [12]|next portal|plus portal)|public opinions|public research)\s+to\s+)?(?:research|find|search(?:\s+for)?|look\s+up|pull\s+up|check|analy[sz]e|investigate)\s+/i,
      ''
    )
    .replace(
      /\b(?:using|with|through|in|on)\s+(?:westlaw|lexis(?:nexis|\+)?|court\s*listener|(?:legal library [12]|next portal|plus portal)|public opinions|public research)\b/gi,
      ''
    )
    .replace(
      /^(?:the\s+)?(?:law|case\s*law|legal\s+authorit(?:y|ies)|cases?)\s+(?:on|about|for|of)\s+/i,
      ''
    )
    .replace(/^(?:whether|if)\s+/i, '')
    .trim();
  query = outwardSanitizedQuery(query || text, sensitiveTerms);
  return query;
}

function botForProvider(bots: Bot[], provider: ResearchProvider) {
  return bots.find(bot => providerFor(bot as ResearchBot) === provider);
}

export function selectInlineResearchBot(
  bots: Bot[],
  _statuses: ResearchPortalStatuses = {},
  namedProvider?: ResearchProvider
) {
  const sources = bots.filter(
    bot => !bot.off && !bot.kind && sourceBot(bot.id)
  );
  if (namedProvider) return botForProvider(sources, namedProvider);
  // A signed-in account is an option, never implicit permission to use it.
  return botForProvider(sources, 'courtlistener');
}

export function inferResearchJurisdiction(
  text: string,
  bot?: Pick<Bot, 'jurisdiction'>
) {
  return (
    detectJurisdictionMentions(text)[0] ?? bot?.jurisdiction?.slice(0, 160)
  );
}

export async function readResearchPortalStatuses(): Promise<ResearchPortalStatuses> {
  const api = window.ordinResearch;
  if (!api?.providerSessionStatus) return {};
  const rows = await Promise.all(
    (['westlaw', 'lexis'] as const).map(provider =>
      api
        .providerSessionStatus(provider)
        .then(
          result => [provider, result.ok ? result.value : undefined] as const
        )
        .catch(() => [provider, undefined] as const)
    )
  );
  return Object.fromEntries(rows.filter(([, status]) => status));
}
