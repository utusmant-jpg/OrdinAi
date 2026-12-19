import {
  exactUSCodeSection,
  supremeCourtDocket,
} from '@affine/electron/ordin-research';

import {
  asksAboutRecord,
  detectChatResearchIntent,
  namedResearchProvider,
  type ResearchPortalStatuses,
} from '../assistant/chat-research';
import { socialReply } from '../assistant/conversational-reply';
import { enabledResearchSources } from '../research/source-access';
import type { Bot, Thread, WorkspaceState } from '../workspace-state';
import { isResearchAgent } from './directory';
import { forbidsLookup } from './public-question';
import { requestedAuthorities, requestedSites } from './research-scope';

export function recentChat(
  threads: Thread[],
  botId?: string,
  projectId?: string
) {
  return threads
    .filter(
      t => t.botId === botId && t.projectId === projectId && !t.contextThreadId
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id;
}

export function addressedTask(
  input: string,
  agents: Bot[],
  includeAssistant = true
) {
  const match =
    /^(?:@|(?:(?:can|could|would) you |please |go )?ask\s+)(.*)$/is.exec(
      input.trim()
    );
  if (!match) return;
  const body = match[1];
  for (const agent of [
    ...agents,
    ...(includeAssistant ? [{ name: 'Assistant', id: '' }] : []),
  ].sort((a, b) => b.name.length - a.name.length)) {
    if (
      body.slice(0, agent.name.length).toLowerCase() !==
      agent.name.toLowerCase()
    )
      continue;
    const tail = body.slice(agent.name.length);
    if (!/^(?:$|[\s,:])/u.test(tail)) continue;
    if (!input.trim().startsWith('@') && !/^\s+to\s+/i.test(tail)) continue;
    return {
      id: agent.id || undefined,
      name: agent.name,
      prompt: tail.replace(/^[\s,:]+(?:to\s+)?/i, '').trim(),
    };
  }
  return undefined;
}

export function plainStatute(text: string) {
  return /^(?:(?:find|look up|show me|check) (?:the )?(?:current )?(?:text of )?)?\d{1,2} U\.?S\.?C\.?\s*§?\s*\d+[a-z]?(?:\([a-z0-9]+\))*[.?]?$/i.test(
    text
  );
}

const records =
  /\b(?:dockets?|court records?|filings?|filed|case (?:no\.?|number)|court schedule|PACER|RECAP|\d{1,2}[:-]\d{2}-(?:cr|cv)-\d+)\b/i;
const internet =
  /\b(?:web|internet|google|online|official site|local rules?|news|court website)\b/i;
export function wantsLookup(prompt: string, agent?: Bot) {
  if (
    !prompt.trim() ||
    forbidsLookup(prompt) ||
    socialReply(prompt) ||
    (asksAboutRecord(prompt) &&
      !(
        requestedAuthorities(prompt).length &&
        /\b(?:research|compare|contrast|distinguish|analyze)\b/i.test(prompt)
      ))
  )
    return false;
  const authority =
    !!exactUSCodeSection(prompt) ||
    requestedAuthorities(prompt).length > 0 ||
    /\b\d{1,3}\s+U\.?\s*S\.?\s+\d|\b\d{4}-Ohio-\d|\bcase law\b|\blegal (?:standard|test|authority|basis)\b/i.test(
      prompt
    );
  if (
    authority &&
    /\b(?:can|could|would|does|why|how|is|analy[sz]e|apply|cover|require|research|explain|liability|check|find|compare|interpret|under)\b/i.test(
      prompt
    ) &&
    !/\b(?:quote|where|find|locate|in)\b.{0,60}\b(?:report|files?|exhibit|transcript|record|discovery)\b/i.test(
      prompt
    ) &&
    !/\b(?:in|from) (?:my|our|the) (?:report|files?|exhibit|transcript|record|discovery)\b/i.test(
      prompt
    )
  )
    return true;
  if (
    /\b(?:previous answer|above answer|prior answer|my documents|my evidence|our documents|my files|my chats|previous chats|last reply|what did .* say|review this reply from)\b/i.test(
      prompt
    ) ||
    /^(?:please )?(?:remember|always|never|from now on|i (?:prefer|like|want my)|for this (?:agent|matter|project)\b)|\b(?:do not|don't|without) (?:search|look|research|brows)|\b(?:draft|write|rewrite|revise|create|format|draw|visualize|summari[sz]e|rephrase|shorten|explain (?:that|this)|turn (?:it|that|this) into|what (?:did|do) (?:i|you)|in (?:my|our|the) (?:files|discovery|transcript|evidence|record|report))\b/i.test(
      prompt
    )
  )
    return false;
  if (
    /\b(?:suppress(?:ion|ed)?|admissible|inadmissible|constitutional|warrantless|exclusionary rule|jurisprudencia|excluir la prueba|qué dice la ley|es legal|contrary authority|overruled|controlling precedent)\b/i.test(
      prompt
    ) ||
    (/\b(?:cop|ticket|traffic|cops|police|officer|car)\b/i.test(prompt) &&
      /\b(?:dog|k-?9|sniff|toss it|legal|lawful)\b/i.test(prompt)) ||
    supremeCourtDocket(prompt) ||
    plainStatute(prompt) ||
    (/^\s*(?:[1-9]\d?\s+u\.?s\.?c|[1-9]\d{0,2}\s+u\.?s\.?\s+\d)/i.test(
      prompt
    ) &&
      authority) ||
    detectChatResearchIntent(prompt).research
  )
    return true;
  if (
    /\b(?:interview|exhibit|bodycam|body camera|testimony|transcript|discovery packet|case file|evidence file|recording|attachments?|our case|my case)\b/i.test(
      prompt
    )
  )
    return false;
  if (
    /^(?:find case law on|find the current text of|find filings in)$/i.test(
      prompt
    )
  )
    return false;
  const explicit =
    /\b(?:search|find|lookup|look up|check|pull|research|browse|track)\b/i.test(
      prompt
    );
  if (
    explicit &&
    (records.test(prompt) ||
      internet.test(prompt) ||
      /\bu\.?s\.?c\.?\s|§/i.test(prompt))
  )
    return true;
  return (
    !!agent &&
    isResearchAgent(agent) &&
    (explicit ||
      records.test(prompt) ||
      internet.test(prompt) ||
      /§|\bv\.\s|\b(?:law|cases?|statutes?|reasonable suspicion|probable cause|search warrant|exclusionary rule|criminal procedure|sentencing|qualified immunity|double jeopardy|suppression|precedent|constitution\w*|authority|admissible|burden of proof|motion to suppress|rule \d+|court|miranda|hearsay|amendment|u\.?s\.?c\.?|\d+ (?:U\.S\.|F\.\d))\b/i.test(
        prompt
      ))
  );
}

/** Fail closed before offering a query to web search. A provider name may be
 * absent from the sanitized terms, so always inspect the original request. */
export function researchRestriction(prompt: string): string | undefined {
  const sites = requestedSites(prompt);
  const named = namedResearchProvider(prompt);
  const other =
    /\b(?:Bloomberg Law|Fastcase|vLex|HeinOnline|PACER|Casetext|Practical Law|Wolters Kluwer)\b/i.exec(
      prompt
    );
  if (
    other &&
    !/\b(?:without|skip|avoid|no|except|not|do not use)\s*$/i.test(
      prompt.slice(0, other.index)
    )
  )
    return (
      'Open ' +
      other[0] +
      ' in the agent browser to use that source. No public search was sent.'
    );
  if (
    (named && sites.length) ||
    (named &&
      [/\blexis(?:nexis)?\b/i, /\bwestlaw\b/i, /\bcourt\s*listener\b/i].filter(
        source => source.test(prompt)
      ).length > 1)
  )
    return 'Use a separate request for each legal database or website so the search stays within your chosen sources.';
  if (
    sites.some(s => sites.includes('-' + s)) ||
    [...prompt.matchAll(/\bsite:\s*(\S*)/gi)].some(
      match =>
        !/^(?:(?:[a-z\d][a-z\d-]*\.)+[a-z]{2,}|gov|edu|mil|org)[.,;)]?$/i.test(
          match[1]
        ) || !sites.length
    )
  )
    return 'Specify a public domain for this search and remove conflicting source restrictions.';
  if (
    !named &&
    !sites.length &&
    /\b(?:only (?:use|search|consult)|(?:use|search|consult) only|limit (?:your )?(?:research|search|sources) to)\b/i.test(
      prompt
    ) &&
    !/\b(?:primary (?:law|authority|authorities|sources)|public (?:web|sources)|open web|opinions?|cases|statutes|decisions|evidence|files)\b/i.test(
      prompt
    )
  )
    return 'Specify a legal database or a public domain to keep the search within your chosen sources.';
  if (sites.join(' ').length + sites.length * 8 >= 290)
    return 'Split the source list into shorter searches to keep every domain restriction.';
  return undefined;
}

export function searchPlan(
  prompt: string,
  state: WorkspaceState,
  statuses: ResearchPortalStatuses,
  original = prompt
) {
  if (
    researchRestriction(original) ||
    (prompt !== original && researchRestriction(prompt))
  )
    return { web: false, sources: [] };
  const named =
    namedResearchProvider(original) ?? namedResearchProvider(prompt);
  const allowed = enabledResearchSources(state);
  const connected = allowed.filter(
    p => p === 'courtlistener' || statuses[p] === 'provider-page'
  );
  const noWeb =
    /\b(?:no|without|skip|avoid) (?:the )?(?:web|internet|google)\b/i.test(
      original + ' ' + prompt
    );
  // A disabled web search can still use enabled public opinions. Never
  // silently reroute a specific source request or opt in a subscription.
  if (!named) {
    const web = !state.researchOff && !state.webResearchOff && !noWeb;
    const publicOnly =
      !web &&
      !noWeb &&
      !requestedSites(original).length &&
      !requestedSites(prompt).length &&
      !internet.test(original) &&
      !records.test(original);
    return {
      web,
      sources: connected.filter(p => publicOnly && p === 'courtlistener'),
    };
  }
  return { web: false, sources: connected.filter(p => p === named) };
}

// Resolve explicit handoffs before automatic assignment. Keep compound
// instructions together as one assignment.
export function mainAssignment(input: string, agents: Bot[]) {
  const text = input.trim();
  const direct = addressedTask(text, agents, false);
  if (direct) return direct;
  if (!/\b(?:ask|have|get)\s/i.test(text)) return;
  const lead = text.match(
    /^(?:(?:ok(?:ay)?|please|can you|could you|would you)[, ]+)*(?:(.+?)(?:\s+and\s+|[,;.]\s+)(?:then\s+)?)?(ask|have|get)\s+(.+)$/is
  );
  if (
    !lead ||
    (lead[1] &&
      (!/^(?:find|identify|review|check|read|summari[sz]e|analy[sz]e|prepare|draft|look|compare|examine|give|tell|what|which|how)\b/i.test(
        lead[1]
      ) ||
        /\b(?:not|never|don['’]?t|without|avoid|skip)\b/i.test(lead[1])))
  )
    return;
  const task = addressedTask('@' + lead[3].replace(/^@/, ''), agents, false);
  if (!task || !task.prompt) return;
  if (
    !/^\s+to\s+/i.test(lead[3].replace(/^@/, '').slice(task.name.length)) &&
    !/^(?:verify|review|find|check|look|compare|challenge|research|summari[sz]e|analy[sz]e|prepare|read|confirm|identify|draft|examine|search|explain|test|investigate|list|pull|evaluate|assess)\b/i.test(
      task.prompt
    )
  )
    return;
  return {
    ...task,
    prompt: lead[1] ? lead[1].trim() + '. ' + task.prompt : task.prompt,
  };
}
