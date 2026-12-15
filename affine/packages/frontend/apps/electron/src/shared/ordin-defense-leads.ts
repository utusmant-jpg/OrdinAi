// Local review leads. Never construct a public query from exhibit content.
import type {
  IssueCandidate,
  IssueCitation,
  ScanDocument,
  ScanPassage,
} from './ordin-issue-scan';
import { recordingKind } from './ordin-recordings';

type Lead = Omit<IssueCandidate, 'id'>;
type Hit = { file: ScanDocument; passage: ScanPassage; index: number };
function cite({ file, passage, index }: Hit, context: string): IssueCitation {
  // Keep a lead-in for attribution and negation. Quotes remain contiguous.
  return {
    fileId: file.id,
    fileName: file.name,
    locator: passage.locator,
    excerpt: passage.text.slice(Math.max(0, index - 200), index + 320).trim(),
    context,
  };
}
const favorable =
  /\b(?:den(?:ies|ied|ying)\b|alibi\b|(?:could not|couldn't|unable to|failed to) (?:positively )?(?:identify|recognize|see)\b|(?:was|were) (?:elsewhere|not (?:there|present|at the scene))\b|mistaken identi(?:ty|fication)\b|(?:no|without) (?:match|identification|connection)\b|(?:excluded|eliminated) as (?:a |the )?(?:source|suspect)\b|(?:did not|didn't|never) (?:touch|hit|tell|take|see|know|possess|drive|go|own)\b)/i;
const benefit =
  /\b(?:leniency|benefits?|reward|paid|payment|immunity|favo[u]?rable treatment|cooperation agreement|plea (?:deal|agreement)|(?:reduced|dropped|dismissed) charges?|charges? (?:were )?(?:dropped|reduced|dismissed)|promise[ds]? (?:of )?(?:consideration|a deal))\b/i;
const disclosure =
  /\b(?:not (?:yet )?(?:disclosed|produced|provided)|undisclosed|withheld|disclosed|provided to (?:the )?defen[cs]e|produced to (?:the )?defen[cs]e)\b/i;
function disclosureContext(text: string) {
  const mentions = [...text.matchAll(new RegExp(disclosure, 'gi'))];
  const negative = mentions.some(m =>
    /^(?:not|undisclosed|withheld)/i.test(m[0])
  );
  const positive = mentions.some(
    m => !/^(?:not|undisclosed|withheld)/i.test(m[0])
  );
  const possession =
    /\b(?:prosecutor|police|state|government)(?:'s)? (?:had|received|possess(?:ed|ion)|knew|held|obtained)\b/i.test(
      text
    );
  return [
    negative && positive
      ? 'Mixed disclosure language'
      : negative
        ? 'Possible nondisclosure mentioned'
        : positive
          ? 'Disclosure mentioned'
          : 'Disclosure unknown',
    possession ? 'Possible government knowledge' : 'Possession unknown',
  ].join(' · ');
}

const sequence = [
  [
    'Stop or restraint',
    /\b(?:traffic stop|stopped|detain\w*|handcuff\w*|under arrest|free to leave|in custody)\b/i,
  ],
  [
    'Consent discussed',
    /\b(?:gave consent|consented|permission to search|consent was given)\b/i,
  ],
  [
    'Consent contested or withdrawn',
    /\b(?:revok\w*|withdraw\w*|withdrew|refus\w*|denied|limited|without|no) (?:\w+ ){0,2}consent\b|\b(?:stop searching|do not consent|consent (?:was )?(?:withdrawn|revoked|refused|denied))\b/i,
  ],
  [
    'Search or seizure',
    /\b(?:searched|seized|search began|search warrant|continued (?:the )?search)\b/i,
  ],
  [
    'Warnings or waiver',
    /\b(?:Miranda|read (?:\w+ )?rights|waiv\w* (?:\w+ )?rights)\b/i,
  ],
  ['Questioning', /\b(?:interrogat\w*|questioned|questioning)\b/i],
  [
    'Request to stop or for counsel',
    /\b(?:asked for (?:a |an )?(?:lawyer|attorney)|want (?:a |my )?lawyer|invoked\w*|remain silent)\b/i,
  ],
] as const;
const witnessId =
  /\b(?:witness|informant)\s*(?:id\s*[:#-]?|#|number)\s*([a-z0-9-]{0,30}\d[a-z0-9-]{0,30})\b/i;
const reference =
  /\b(?:event|incident|stop|search|arrest|interview)\s+(?:id\s*[:#-]?|#|number)\s*([a-z0-9-]{0,30}\d[a-z0-9-]{0,30})\b/i;
const obscured =
  /\b(?:off[- ]camera|muted|inaudible|obstructed|out of (?:view|frame)|no (?:audio|speech)|silent|silence|not visible|cannot see|cannot hear)\b/i;
function basis(text: string) {
  if (
    /\b(?:translated|translation|interpreter|paraphras\w*|summary)\b/i.test(
      text
    )
  )
    return 'Translation or summary';
  if (/\b(?:heard from|told by|secondhand|reportedly)\b/i.test(text))
    return 'Reported account';
  if (/\b(?:personally|I (?:saw|heard|observed)|firsthand)\b/i.test(text))
    return 'Possible firsthand account';
  return 'Basis unclear';
}

// Opposing *explicit* ordering claims. Passage order alone never establishes
// the order of events, and a gap is never treated as an opposing version.
function orderClaim(text: string) {
  const consent = /\b(?:consent(?:ed)?|permission)\b/.source;
  const search = /\b(?:search(?:ed|ing)?|seizure|seized)\b/.source;
  const find = (a: string, b: string) =>
    new RegExp(
      a + '[^.!?\\n]{0,50}\\b(before|after)\\b[^.!?\\n]{0,50}' + b,
      'i'
    ).exec(text);
  if (
    /\b(?:never|no|did not|denied|didn't|withdrawn|refused|disputed)\b/i.test(
      text
    )
  )
    return;
  const direct = find(consent, search),
    reversed = find(search, consent);
  if (direct && reversed) return;
  if (!direct && !reversed) return;
  const first = direct
    ? direct[1].toLowerCase() === 'before'
    : reversed?.[1].toLowerCase() === 'after';
  return first ? 'Consent before search' : 'Search before consent';
}

function artifactCheck(documents: ScanDocument[]) {
  const leads: Lead[] = [];
  const inventory = new Map<string, ScanDocument[]>();
  for (const file of documents)
    for (const name of new Set([file.name, ...(file.aliases ?? [])])) {
      const key = name.toLowerCase();
      const matches = inventory.get(key) ?? [];
      if (
        !matches.some(
          m => m.id === file.id || (m.sha256 && m.sha256 === file.sha256)
        )
      )
        matches.push(file);
      inventory.set(key, matches);
    }
  const gaps = new Map<string, IssueCitation[]>();
  for (const file of documents)
    for (const passage of file.passages) {
      const pattern =
        /\b(?:attachment|file|filename|recording|exhibit|enclosed|attached)\s*[:#]?\s*(?:"([^"\r\n]{1,150}\.\w{2,5})"|([\w.-]+\.(?:pdf|m4a|wav|mp3|webm|mov|avi|mp4|docx|png|jpg)))\s*(?:[,·(-]?\s*(?:duration|length)\s*:?\s*(\d{1,3}):([0-5]\d):([0-5]\d))?/gi;
      for (const match of passage.text.matchAll(pattern)) {
        const name = (match[1] ?? match[2]).toLowerCase();
        const matches = inventory.get(name) ?? [];
        const expected = match[3]
          ? Number(match[3]) * 3600 + Number(match[4]) * 60 + Number(match[5])
          : 0;
        const disposition = passage.text
          .slice(
            match.index + match[0].length,
            match.index + match[0].length + 55
          )
          .split(/[.\n;]/)[0];
        if (
          /\b(?:excluded from (?:the )?production|intentionally omitted|outside (?:the )?scope)\b/i.test(
            disposition
          )
        )
          continue;
        const reason = !matches.length
          ? 'No filename match'
          : matches.length > 1
            ? 'Multiple filename matches'
            : matches[0].unreadable
              ? 'File present but unreadable'
              : expected &&
                  matches[0].duration !== undefined &&
                  matches[0].duration + 1 < expected
                ? 'Recording shorter than referenced duration'
                : '';
        if (!reason) continue;
        const title = reason + ' · ' + name;
        const refs = gaps.get(title) ?? [];
        refs.push(
          cite({ file, passage, index: match.index }, 'Production reference')
        );
        gaps.set(title, refs);
      }
    }
  for (const [title, citations] of gaps)
    leads.push({
      kind: 'missing-evidence',
      title,
      citations,
      detail:
        'Check the receipt, identifiers and original against the reference. A renamed or edited exhibit may explain the difference.',
      limitations:
        'This comparison cannot establish that evidence was withheld.',
      query:
        'criminal discovery supplemental production completeness preservation obligations',
    });
  return leads;
}

export function defenseLeads(documents: ScanDocument[]): Lead[] {
  const leads = artifactCheck(documents);
  const placement: IssueCitation[] = [];
  const favorableRefs: IssueCitation[] = [],
    benefits: IssueCitation[] = [];
  const witnesses = new Map<string, IssueCitation[]>();
  const events = new Map<string, IssueCitation[]>();
  const reportEvents = new Map<string, IssueCitation[]>();
  const recordingEvents = new Map<string, IssueCitation[]>();
  const push = (
    map: Map<string, IssueCitation[]>,
    key: string,
    ref: IssueCitation
  ) => {
    const refs = map.get(key) ?? [];
    refs.push(ref);
    map.set(key, refs);
  };
  for (const file of documents)
    for (const passage of file.passages) {
      const value = passage.text;
      const hit = (index: number, context: string) =>
        cite({ file, passage, index }, context);
      // A placement notice can identify impeachment material without
      // describing the underlying conduct or offering any inducement.
      const listNotice =
        /\b(?:brady|giglio)(?:\s*[/&-]\s*(?:brady|giglio))?\s+list\b|\bdo[- ]not[- ]call\s+list\b/i.exec(
          value
        );
      if (listNotice)
        placement.push(hit(listNotice.index, 'Witness list reference'));
      const favorableHit = [
        ...value.matchAll(new RegExp(favorable, 'gi')),
      ].find(
        m =>
          !/^den(?:ies|ied) (?:the |a |his |her )?(?:motion|request|petition|application|relief|appeal|bail|bond|leave|rehearing|access|continuance)\b/i.test(
            value.slice(m.index)
          )
      );
      if (favorableHit) {
        const ref = hit(favorableHit.index, '');
        ref.context = disclosureContext(ref.excerpt);
        favorableRefs.push(ref);
      }
      const incentive = benefit.exec(value);
      if (incentive) {
        const ref = hit(incentive.index, '');
        if (
          /\b(?:witness|testif\w*|informant|cooperat\w*|in exchange for|testimony)\b/i.test(
            ref.excerpt
          )
        ) {
          ref.context = disclosureContext(ref.excerpt);
          benefits.push(ref);
        }
      }
      // Never merge on a name alone. Require exactly one unambiguous
      // identifier in the passage, including the identifier namespace.
      const keyFor = (pattern: RegExp) => {
        const ids = new Set(
          [...value.matchAll(new RegExp(pattern, 'gi'))].map(
            match =>
              match[0].split(/[ #]/)[0].toLowerCase() +
              ' ' +
              match[1].toUpperCase()
          )
        );
        return ids.size === 1 ? [...ids][0] : undefined;
      };
      const witness = keyFor(witnessId);
      if (witness)
        push(witnesses, witness, hit(value.search(witnessId), basis(value)));
      const event = keyFor(reference);
      const steps = sequence
        .flatMap(([label, pattern]) => {
          const m = pattern.exec(value);
          return m ? [{ label, index: m.index }] : [];
        })
        .sort((a, b) => a.index - b.index);
      const order = event ? orderClaim(value) : undefined;
      if (!steps.length && !obscured.test(value) && !order) continue;
      // For passages without an event ID, keep each source separate.
      const key = event ?? file.id;
      for (const step of steps) push(events, key, hit(step.index, step.label));
      if (!event) continue;
      if (recordingKind(file.name)) {
        const gap = obscured.exec(value);
        push(
          recordingEvents,
          event,
          hit(
            gap?.index ?? steps[0]?.index ?? value.search(reference),
            gap ? 'Limited recording coverage' : (order ?? 'Recorded sequence')
          )
        );
      } else if (
        /\b(?:report|affidavit|narrative)\b/i.test(
          file.name.replace(/[-_]/g, ' ')
        ) &&
        (steps.length || order)
      ) {
        push(
          reportEvents,
          event,
          hit(
            steps[0]?.index ?? value.search(reference),
            order ?? 'Reported sequence'
          )
        );
      }
    }
  if (placement.length)
    leads.push({
      kind: 'legal-angle',
      title: 'Witness disclosure list references',
      detail:
        'Check the named witness, the notice and its service date. Locate the underlying records and compare them with the testimony.',
      citations: placement,
      limitations:
        'A list reference alone does not prove placement, misconduct, false testimony or a disclosure violation.',
      query:
        'Brady Giglio witness impeachment disclosure list underlying records criminal discovery',
    });
  if (favorableRefs.length)
    leads.push({
      kind: 'legal-angle',
      title: 'Potentially favorable evidence',
      detail:
        'Check denials, identification limits and alibi references against the charged conduct and contrary accounts. Trace who knew of each item and when the defense received it.',
      citations: favorableRefs,
      limitations:
        'The excerpt may quote or dispute a claim. Verify attribution, disclosure, relevance and materiality before assessing Brady.',
      query:
        'Brady favorable exculpatory evidence materiality prosecution team disclosure timing criminal defense',
    });
  if (benefits.length)
    leads.push({
      kind: 'legal-angle',
      title: 'Potential witness incentives or impeachment material',
      detail:
        'Compare benefits, denials and agreements with testimony and disclosure records. Request any underlying agreement and payment history.',
      citations: benefits,
      limitations:
        'Verify recipient, terms, government knowledge and disclosure dates. A reference alone cannot establish bias or a Giglio violation.',
      query:
        'Giglio Brady witness benefit promises impeachment evidence prosecution disclosure obligations',
    });
  for (const [id, citations] of witnesses) {
    if (citations.length < 2) continue;
    leads.push({
      kind: 'legal-angle',
      title: 'Compare accounts for ' + id,
      citations,
      detail:
        'Check the witness identifier and compare each version with the original words, any corroboration and possible incentives.',
      limitations:
        'A translation, paraphrase, changed vantage point or reused identifier can explain different accounts. No credibility finding is made.',
      query:
        'prior inconsistent statements witness impeachment foundation admissibility',
    });
  }
  for (const [key, citations] of events) {
    const labels = new Set(citations.map(c => c.context));
    if (
      !labels.has('Consent contested or withdrawn') &&
      !labels.has('Request to stop or for counsel') &&
      labels.size < 2
    )
      continue;
    const name = documents.find(file => file.id === key)?.name ?? key;
    leads.push({
      kind: 'legal-angle',
      title: 'Review police conduct · ' + name,
      citations,
      detail:
        'Follow each source in passage order. Check when restraint began, the scope and withdrawal of consent, authority to continue, warnings and any invocation.',
      limitations:
        'Passage order may differ from event order. Verify clocks, jurisdiction and applicable dates. The absence of a cited step does not establish that it was omitted.',
      query:
        'criminal defense suppression seizure consent withdrawal scope Miranda invocation right to counsel',
    });
  }
  for (const [key, reports] of reportEvents) {
    const recordings = recordingEvents.get(key);
    if (!recordings?.length) continue;
    const limited = recordings.every(
      row => row.context === 'Limited recording coverage'
    );
    const competing = reports.some(report =>
      recordings.some(
        rec =>
          (report.context === 'Consent before search' &&
            rec.context === 'Search before consent') ||
          (report.context === 'Search before consent' &&
            rec.context === 'Consent before search')
      )
    );
    leads.push({
      kind: 'legal-angle',
      title:
        (competing
          ? 'Competing accounts of consent timing for '
          : limited
            ? 'Check coverage for '
            : 'Compare report and recording for ') + key,
      detail: limited
        ? 'Verify gaps and locate any alternate recording. Silence or an obstructed view cannot disprove an account.'
        : 'Check the order of actions in the report against the recording at each cited interval. Confirm the identifier, source clock and any offsets first.',
      citations: [...reports, ...recordings],
      limitations:
        'An event identifier alone cannot align camera clocks or prove a discrepancy. Inspect the original before using a passage.',
      query:
        'police report recording discrepancies authentication completeness impeachment',
    });
  }
  return leads;
}
