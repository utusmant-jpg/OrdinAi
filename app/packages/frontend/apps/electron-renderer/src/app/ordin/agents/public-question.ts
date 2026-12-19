import {
  exactUSCodeSection,
  type ResearchTraceStep,
  supremeCourtDocket,
} from '@affine/electron/ordin-research';

import { namedResearchProvider } from '../assistant/chat-research';
import { requestedSections } from '../assistant/research-plan';
import type { Thread } from '../workspace-state';
import {
  applyResearchSites,
  requestedAuthorities,
  requestedDates,
  requestedJurisdictions,
} from './research-scope';

const refinement =
  /^(?:(?:ok(?:ay)?|so|and|but|then|also)[, ]+)*(?:go deeper|dig deeper|what (?:if|about|did|happened)|how (?:about|does|would)|why\b|could that|does (?:that|this|it)|find (?:more|contrary|later|adverse)|challenge|check (?:that|its)|any (?:updates?|contrary|later|exceptions)|cite (?:that|it)|quote|verify (?:it|that)|distinguish|compare (?:that|this)|what[’']?s (?:changed|next)|y si|qué pasa si|is (?:this|that|it) still)\b/i;
const privateIntent =
  /\b(?:don['’]?t|do not|without|never|no|skip|avoid) (?:use |using |any )?(?:the )?(?:search|research|look ?up|brows|web|internet|online|external|public sources)|\b(?:offline|locally|local only|(?:files|evidence|record|documents|discovery) only)\b/i;
export function forbidsLookup(input: string) {
  return (
    privateIntent.test(input) ||
    /\b(?:no|without|skip|exclude|omit|do not include) (?:any )?legal (?:analysis|research)\b|\bfacts only\b/i.test(
      input
    )
  );
}
const publicLabel = 'Public search terms';
const moreLabel = 'Public search terms continued';
export function publicTermsTrace(prompt: string): ResearchTraceStep[] {
  return [prompt.slice(0, 1024), prompt.slice(1024, 2048)]
    .filter(Boolean)
    .map((detail, index) => ({
      step: 'decompose',
      label: index ? moreLabel : publicLabel,
      status: 'done',
      detail,
    }));
}
export function lastResearch(thread?: Thread) {
  const last = thread?.messages.at(-1);
  if (!last?.agentResearch || last.role !== 'assistant') return;
  const terms = last.researchTrace
    ?.filter(
      s =>
        s.step === 'decompose' &&
        (s.label === publicLabel || s.label === moreLabel)
    )
    .map(s => s.detail)
    .join('');
  if (!terms) return;
  // Approval removes the provider name from the text sent to that provider.
  // Recover the requested library on follow-ups so its terms cannot silently
  // move from a subscription session to a general search engine.
  const previous = thread?.messages.at(-2);
  const source =
    previous?.role === 'user' && namedResearchProvider(previous.text);
  return source && !namedResearchProvider(terms) ? source + ' ' + terms : terms;
}
export function followUp(input: string, previous?: string) {
  return !!previous && !forbidsLookup(input) && refinement.test(input.trim());
}

// Only fixed terms and public legal locators may cross the search boundary
// automatically. Never splice unmatched prompt text or a project title into a URL.
const concepts: [RegExp, string][] = [
  [/\b(?:plurality|pluralities)\b/i, 'plurality'],
  [/\bconcurr(?:ing|ences?)\b/i, 'concurrence'],
  [/\bdissent(?:ing|s)?\b/i, 'dissent'],
  [
    /\b(?:two[- ]step|unwarned|question[- ]first|warned statement)\b/i,
    'Miranda two-step interrogation',
  ],
  [/\b(?:justice manual|DOJ policy)\b/i, 'Justice Manual'],
  [/\b(?:majority opinion|majority holding)\b/i, 'majority opinion'],
  [
    /\b(?:dog|canine|k-?9|perro|canino)\b.{0,100}\b(?:sniff\w*|stop\w*|search|ticket|car|police|traffic|registro|prueba)\b|\b(?:traffic|car|cop|officer|ticket|agente|multa|policía)\b.{0,160}\b(?:dog|canine|k-?9|perro|canino)\b/i,
    'traffic stop dog sniff',
  ],
  [
    /\b(?:traffic stop|traffic ticket|traffic warning|roadside detention|parada de tráfico)s?\b/i,
    'traffic stop',
  ],
  [
    /\b(?:pause[ds]?|delay\w*|prolong\w*|extend\w*|stopped typing|dejó de escribir)\b/i,
    'prolonged detention',
  ],
  [
    /\b(?:dispatch|warrant check|records check|simultaneous|concurrent)\b/i,
    'concurrent records check',
  ],
  [
    /\b(?:reasonable suspicion|independent suspicion|sospecha razonable)\b/i,
    'reasonable suspicion',
  ],
  [
    /\b(?:suppress(?:ed|ion)?|exclusionary rule|excluir la prueba|toss it)\b/i,
    'suppression',
  ],
  [
    /\b(?:unreasonable search|illegal search|warrantless|search and seizure|cuarta enmienda)\b/i,
    'warrantless search seizure',
  ],
  [/\b(?:cell ?phone|mobile phone|smartphone|teléfono)\b/i, 'cell phone'],
  [/\b(?:consent|consentimiento)\b/i, 'consent'],
  [/\b(?:arrest|detención)\b/i, 'arrest'],
  [
    /\b(?:miranda|custodial interrogation|interrogatorio|right to remain silent)\b/i,
    'Miranda custodial interrogation',
  ],
  [/\b(?:invok\w*|invocation)\b/i, 'invocation'],
  [/\b(?:attorney|counsel|lawyer|abogado)\b/i, 'right to counsel'],
  [
    /\b(?:hearsay|testimonial|confrontation)\b/i,
    'testimonial hearsay confrontation clause',
  ],
  [/\b(?:911|ongoing emergency)\b/i, '911 ongoing emergency'],
  [/\b(?:due process|debido proceso)\b/i, 'due process'],
  [
    /\b(?:exculpatory|Brady|Giglio)\b/i,
    'Brady exculpatory evidence disclosure',
  ],
  [
    /\b(?:ineffective assistance|Strickland)\b/i,
    'ineffective assistance of counsel',
  ],
  [/\b(?:double jeopardy)\b/i, 'double jeopardy'],
  [/\b(?:probable cause)\b/i, 'probable cause'],
  [/\b(?:qualified immunity)\b/i, 'qualified immunity'],
  [
    /\b(?:police|officer|policía)\b.{0,75}\b(?:home|house|apartment)\b/i,
    'police home entry',
  ],
  [/\b(?:domestic violence|domestic abuse)\b/i, 'domestic violence'],
  [/\b(?:felony|misdemeanor)\b.{0,40}\barrest\b/i, 'arrest'],
  [/\b(?:sixth amendment|speedy trial)\b/i, 'Sixth Amendment'],
  [/\b(?:frisk|pat.down|terry stop)\b/i, 'Terry stop frisk'],
  [/\b(?:DUI|DWI|drunk driving|OVI)\b/i, 'impaired driving'],
  [/\b(?:field sobriety|breath test|breathalyzer)\b/i, 'sobriety testing'],
  [/\b(?:blood draw|blood test)\b/i, 'blood test'],
  [/\b(?:implied consent)\b/i, 'implied consent'],
  [/\b(?:prosecutorial misconduct)\b/i, 'prosecutorial misconduct'],
  [/\b(?:exigent|emergency aid)\b/i, 'exigent circumstances'],
  [
    /\b(?:fruit of the poisonous tree|attenuation)\b/i,
    'attenuation exclusionary rule',
  ],
  [/\b(?:inevitable discovery)\b/i, 'inevitable discovery'],
  [
    /\b(?:diversity jurisdiction|amount in controversy)\b/i,
    'diversity jurisdiction amount in controversy',
  ],
  [/\b(?:summary judgment)\b/i, 'summary judgment'],
  [/\b(?:class action)\b/i, 'class action'],
  [/\b(?:negligence)\b/i, 'negligence'],
  [/\b(?:employment discrimination)\b/i, 'employment discrimination'],
  [/\b(?:unpaid overtime|wage and hour)\b/i, 'overtime compensation'],
  [/\b(?:child custody)\b/i, 'child custody best interests'],
  [/\b(?:breach of contract)\b/i, 'breach of contract'],
  [/\b(?:civil rights)\b/i, 'civil rights'],
  [/\b(?:free speech|freedom of speech)\b/i, 'freedom of speech'],
  [
    /\b(?:statute of limitations|limitations period)\b/i,
    'statute of limitations',
  ],
  [
    /\b(?:negative treatment|overruled|good law|later treatment|still valid)\b/i,
    'subsequent treatment overruled',
  ],
  [
    /\b(?:contrary|adverse|opposing|counterargument|contra)\b/i,
    'contrary authority',
  ],
  [/\b(?:in depth|exhaustive|thoroughly|deeper)\b/i, 'in depth'],
];
export function researchQuestion(
  input: string,
  previous?: string,
  jurisdiction?: string
) {
  const text = input.trim().replace(/\s+/g, ' ');
  if (!text || forbidsLookup(text)) return;
  if (
    /\b(?:confidential|privileged|ssn|password|address|exhibit|clinic|diary)\b|@|https?:|\[S\d/i.test(
      text
    )
  )
    return;
  // Require an inline check for a likely private name instead of automatically
  // acting on an ambiguous instruction about someone in a case.
  if (
    /\b(?:whether|client|witness|victim|defendant|officer|suspect|named)\s+\p{Lu}\p{Ll}+\s+\p{Lu}\p{Ll}+\b/u.test(
      text
    )
  )
    return;
  const docket = supremeCourtDocket(text);
  if (docket) return 'Supreme Court docket ' + docket.number;
  const follow =
    followUp(text, previous) ||
    (!!previous &&
      /\b(?:that case|that ruling|this research|turn (?:it|this|that) into|those cases|the above|that opinion)\b/i.test(
        text
      ));
  const authorities = requestedAuthorities(text);
  const sections = requestedSections(text);
  const statutes = sections.map(
    ({ title, section, subsection }) =>
      title + ' U.S.C. § ' + section + subsection
  );
  const docketNumber = follow
    ? supremeCourtDocket(previous ?? '')?.number
    : undefined;
  if (
    previous &&
    docketNumber &&
    /\b(?:docket|filings?|status|updates?|entries)\b/i.test(text)
  )
    return applyResearchSites(previous, text);

  // Public locators stand in for party names. If a caption, rule or section
  // would disappear during conversion, leave the whole query for review.
  const captionCount = text.match(/\b(?:v(?:s)?\.?|versus)\s/gi)?.length ?? 0;
  if (
    captionCount > authorities.length ||
    /\b(?:rule|code)\s*\d/i.test(text.replace(/\bU\.?\s*S\.?\s*Code/gi, '')) ||
    // Implausible Ohio third-series volumes need confirmation in context.
    /\b[2-9]\d{2,}\s+Ohio St\.\s*3d/i.test(text) ||
    (text.match(/§+|\bsections?(?=\s+\d)/gi)?.length ?? 0) > sections.length ||
    (sections.length === 1 &&
      !authorities.length &&
      !exactUSCodeSection(
        text
          .replace(/\bU\.?\s*S\.?\s*Code/gi, 'USC')
          .replace(/\bsection\b/gi, '§')
      ))
  )
    return;
  const topics = concepts
    .filter(([pattern]) => pattern.test(text))
    .map(([, term]) => term);
  const amendments = text.match(
    /\b(?:First|Second|Fourth|Fifth|Sixth|Eighth|Fourteenth) Amendment\b/gi
  );
  if (amendments) topics.push(...amendments);
  if (
    !follow &&
    !authorities.length &&
    !statutes.length &&
    !topics.some(
      x =>
        !/^in depth|^contrary|^subsequent|^prolonged|^concurrent|^invocation|^plurality|^concurrence|^dissent/.test(
          x
        )
    )
  )
    return;
  const courts = requestedJurisdictions(text);
  if (
    !courts.length &&
    !follow &&
    jurisdiction &&
    !statutes.length &&
    !authorities.length
  )
    courts.push(...requestedJurisdictions(jurisdiction));
  const seed = follow
    ? docketNumber
      ? 'U.S. Supreme Court opinion ' + docketNumber
      : previous
    : '';
  const depth = /\b(?:exhaustive|comprehensive|every case)\b/i.test(text)
    ? 'comprehensive'
    : /\b(?:memo|motion|memorandum|compare|contrast|distinguish)\b/i.test(text)
      ? 'in depth'
      : '';
  const query = applyResearchSites(
    [
      ...new Set(
        [
          seed,
          ...authorities,
          ...statutes,
          ...courts,
          ...requestedDates(text),
          ...topics,
          depth,
        ].filter(Boolean)
      ),
    ].join(' '),
    text
  );
  return query.length <= 2000 ? query : undefined;
}
