import type { DefenseFinding } from '../sections/defense-record';
import type { LibraryFile, Project } from '../workspace-state';

const LEGAL_TERMS = new Set(
  'Compare Give Circuit Circuits Federal State Research Find Verify Rodriguez Caballes Kincaid Sharpe Supreme Holding Controlling Compare Explain Identify Distinguish Quote Under Miranda Terry Mapp Katz Leon Edwards Arizona Ohio Brady Giglio Crawford Strickland Daubert Frye Apprendi Blakely Jackson Fourth Fifth Sixth Fourteenth Amendment Constitution Colorado Court Supreme District Appeals Rule Rules Statute Section DNA DUI DUII GPS PDF OCR GovInfo CourtListener Westlaw Lexis United States Police Officer Witness Evidence Search Seizure Statement Interview Interrogation Bodycam Recording Video Audio Discovery Motion Criminal Defense Suppression Consent Warrant Forensic Autopsy Laboratory Lab Report Reports Defendant Prosecution Impeachment Reliability Authentication Voluntariness Custody Chain'.split(
    ' '
  )
);
const COMMON_CAPITALS = new Set(
  'The A An In On At If When Where What Why How Who Did Does Is Are Was Were He She They It This That These Those January February March April May June July August September October November December'.split(
    ' '
  )
);

function collapse(text: string) {
  return text
    .replace(/\[[SR][1-9]\d{0,2}\b[^\]\r\n]{0,240}\]/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[`*_#>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function redactIdentifiers(text: string) {
  return text
    .replace(
      /(?<![\p{L}\p{N}])\d{1,6}\s+[\p{L}0-9.'-]+(?:\s+[\p{L}0-9.'-]+){0,3}\s+(?:street|st|avenue|ave|road|rd|lane|ln|drive|dr|court|ct|trail|trl|boulevard|blvd|highway|hwy)(?![\p{L}\p{N}])/giu,
      '[location]'
    )
    .replace(/(?<!\d)\d{3}[-.]\d{3}[-.]\d{4}(?!\d)/g, '[identifier]')
    .replace(/(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g, '[identifier]');
}

function redactExact(text: string, terms: string[]) {
  let result = text;
  for (const term of [...new Set(terms.map(item => item.trim()))]
    .filter(item => item.length >= 4)
    .sort((a, b) => b.length - a.length)) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(
      new RegExp('(?<![\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])', 'giu'),
      '[name]'
    );
  }
  return result;
}

function redactProperNames(text: string) {
  return text.replace(
    /(?<![\p{L}\p{N}])([\p{Lu}][\p{Ll}]{2,}(?:\s+[\p{Lu}][\p{Ll}]{2,}){0,3})(?![\p{L}\p{N}])/gu,
    (match: string) => {
      const words = match.split(/\s+/);
      return words
        .map(word =>
          LEGAL_TERMS.has(word) || COMMON_CAPITALS.has(word) ? word : '[name]'
        )
        .join(' ');
    }
  );
}

export function caseSensitiveTerms(
  project?: Project,
  files: LibraryFile[] = []
) {
  const terms: string[] = [];
  if (project?.name) terms.push(project.name);
  for (const finding of project?.findings ?? []) {
    if (finding.witness.trim()) terms.push(finding.witness);
  }
  for (const file of files.filter(file => file.projectId === project?.id)) {
    const stem = file.name
      .replace(/\.[^.]+$/, '')
      .replace(
        /^(?:OUTLET|PUBLIC|DA|COURT|RECORD|AUDIO|VIDEO|IMAGE|DOCUMENT|REDACTED|FINAL|COPY|HOSTED|DERIVED)[-_ ]+/i,
        ''
      );
    for (const match of stem.matchAll(
      /[\p{Lu}][\p{Ll}]{2,}(?:[-\s][\p{Lu}][\p{Ll}]{2,})+/gu
    ))
      terms.push(match[0].replace(/[-_]+/g, ' '));
  }
  return terms.filter(term => term.length >= 4 && term.length <= 120);
}

export function sanitizeResearchText(
  text: string,
  sensitiveTerms: string[] = [],
  limit = 900
) {
  return redactProperNames(
    redactExact(redactIdentifiers(collapse(text)), sensitiveTerms)
  )
    .replace(/(?:\[name\][,;:\s]+){2,}/g, '[name] ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit)
    .replace(/[\s,;:.-]+$/, '');
}

function brief(text: string, limit: number) {
  const value = collapse(text);
  if (value.length <= limit) return value;
  return value.slice(0, limit).replace(/[\s,;:.-]+[\p{L}\p{N}]{0,12}$/u, '');
}

function doctrineCues(text: string) {
  const cues: string[] = [];
  if (/miranda|custod|interrogat|confession|voluntar/i.test(text))
    cues.push('Miranda custody voluntariness suppression');
  if (/consent|search|seiz|warrant|fourth/i.test(text))
    cues.push('search seizure suppression scope');
  if (/inconsist|contradict|discrep|impeach|prior statement/i.test(text))
    cues.push('inconsistent statements impeachment');
  if (/dna|forensic|lab|autopsy|toxicology|fingerprint/i.test(text))
    cues.push('forensic reliability chain of custody');
  if (/bodycam|body[- ]worn|video|recording|footage/i.test(text))
    cues.push('recording completeness authentication');
  return [...new Set(cues)].slice(0, 3).join(' ');
}

export function defenseIssueResearchQuery(
  finding: Pick<
    DefenseFinding,
    'charge' | 'element' | 'observation' | 'direction' | 'nextStep'
  >,
  sensitiveTerms: string[] = []
) {
  const issue = [finding.element, finding.charge]
    .map(value => value.trim())
    .filter(Boolean)
    .join(' ');
  const source = issue || finding.observation;
  const cues = doctrineCues(
    [source, finding.nextStep].filter(Boolean).join(' ')
  );
  const discrepancy = /discrep|contradict|timeline|inconsist/i.test(source)
    ? ' inconsistent witness statements impeachment'
    : '';
  return sanitizeResearchText(
    [source, cues, discrepancy, 'criminal defense research']
      .filter(Boolean)
      .join(' '),
    sensitiveTerms,
    420
  );
}

export function chatIssueResearchQuery(
  question: string,
  answer: string,
  sensitiveTerms: string[] = []
) {
  const answerLead = answer
    .split(/(?<=[.!?])\s+/)
    .filter(sentence =>
      /issue|suppress|search|seiz|miranda|consent|conflict|inconsist|missing|evidence|forensic|recording|witness|statement/i.test(
        sentence
      )
    )
    .slice(0, 2)
    .join(' ');
  return sanitizeResearchText(
    [
      brief(question, 140),
      brief(answerLead || answer, 260),
      doctrineCues(question + ' ' + answer),
    ]
      .filter(Boolean)
      .join(' '),
    sensitiveTerms,
    420
  );
}

export function discrepancyResearchQuery(
  firstClaim: string,
  secondClaim: string,
  sensitiveTerms: string[] = []
) {
  return sanitizeResearchText(
    [
      'inconsistent witness statements impeachment criminal defense',
      brief(firstClaim, 160),
      brief(secondClaim, 160),
    ]
      .filter(Boolean)
      .join(' '),
    sensitiveTerms,
    420
  );
}
