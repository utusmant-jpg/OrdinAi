// Deterministic evidence-grounded issue scan. Every check is scripted —
// no model is involved — and every candidate is tied to record citations
// so the lawyer can verify or dismiss it. The scan surfaces candidates a
// lawyer may not have identified; it does not perform legal analysis, and
// each candidate is labeled with what was and was not established.

import { defenseLeads } from './ordin-defense-leads';
import type { DiscoveryPassage } from './ordin-discovery';
import { isUnconfirmedSpeech } from './ordin-identifier-matches';
import {
  recordingCoverageLocator,
  recordingInspectionErrorLocator,
} from './ordin-recordings';

// Shared by desktop and paired devices. Preserve late passages and label
// machine readings. Never present a preparation log as evidence.
export function scanPassages(passages: DiscoveryPassage[]): ScanPassage[] {
  const out: ScanPassage[] = [];
  for (const p of passages) {
    if (
      typeof p.locator !== 'string' ||
      typeof p.text !== 'string' ||
      !p.text.trim() ||
      p.locator === recordingCoverageLocator ||
      p.locator === recordingInspectionErrorLocator
    )
      continue;
    const machine =
      !!p.reading ||
      isUnconfirmedSpeech(p) ||
      /\blocal OCR\b|^(?:OCR page|AI page|Frame at|Image)\b/i.test(p.locator);
    out.push({ locator: p.locator, text: p.text, machine });
  }
  return out;
}

export type ScanPassage = { locator: string; text: string; machine?: boolean };
export type ScanDocument = {
  id: string;
  name: string;
  passages: ScanPassage[];
  duration?: number;
  aliases?: string[];
  unreadable?: boolean;
  sha256?: string;
};
export type IssueCitation = {
  fileId: string;
  fileName: string;
  locator: string;
  excerpt: string;
  context?: string;
};
export type IssueCandidate = {
  id: string;
  kind: 'missing-evidence' | 'fact-conflict' | 'legal-angle';
  title: string;
  detail: string;
  limitations: string;
  citations: IssueCitation[];
  query: string;
};

const ARTIFACTS: { pattern: RegExp; label: string; fileHint: RegExp }[] = [
  {
    pattern: /body[- ]?(?:worn )?(?:cam|camera)/i,
    label: 'body-worn camera footage',
    fileHint: /\b(?:bwc|axon)\b/i,
  },
  {
    pattern: /(?:surveillance|security) (?:video|footage|camera)/i,
    label: 'surveillance video',
    fileHint: /\b(?:cctv|surveillance)\b/i,
  },
  {
    pattern: /(?:911|nine[- ]one[- ]one) (?:call|recording|tape)/i,
    label: '911 call recording',
    fileHint: /\b911\b/i,
  },
  {
    pattern: /(?:lab|laboratory) (?:report|results|analysis)/i,
    label: 'lab report',
    fileHint: /\b(?:lab|tox|toxicology)\b/i,
  },
  {
    pattern: /\bdna (?:report|analysis|results)/i,
    label: 'DNA analysis',
    fileHint: /\bdna\b/i,
  },
  {
    pattern: /\b(?:fingerprints?|latent prints?) (?:report|analysis|results)/i,
    label: 'fingerprint analysis',
    fileHint: /\b(?:fingerprints?|latent)\b/i,
  },
  {
    pattern: /\bforensic (?:report|analysis|results)/i,
    label: 'forensic analysis',
    fileHint: /\bforensic\b/i,
  },
  {
    pattern: /dispatch (?:log|recording|record|audio)/i,
    label: 'dispatch log',
    fileHint: /\b(?:dispatch|cad)\b/i,
  },
  {
    pattern: /(?:dash ?cam|in-car video)/i,
    label: 'dash camera video',
    fileHint: /\b(?:dashcam|dash cam)\b/i,
  },
];

function excerpt(text: string, start: number) {
  const from = Math.max(0, start - 120);
  return text.slice(from, start + 240).trim();
}

export function missingEvidence(
  documents: ScanDocument[]
): Omit<IssueCandidate, 'id'>[] {
  const found: Omit<IssueCandidate, 'id'>[] = [];
  for (const artifact of ARTIFACTS) {
    const citations: IssueCitation[] = [];
    for (const doc of documents)
      for (const passage of doc.passages) {
        const hit = artifact.pattern.exec(passage.text);
        if (hit)
          citations.push({
            fileId: doc.id,
            fileName: doc.name,
            locator: passage.locator,
            excerpt: excerpt(passage.text, hit.index),
          });
      }
    if (!citations.length) continue;
    const narrative =
      /\b(?:police report|incident report|memo|statement|narrative|affidavit|complaint|invoice|motion|letter)\b/i;
    const matched = documents.some(doc => {
      const name = doc.name.replace(/[-_]/g, ' ');
      return (
        !narrative.test(name) &&
        (artifact.pattern.test(name) || artifact.fileHint.test(name))
      );
    });
    if (matched) continue;
    found.push({
      kind: 'missing-evidence',
      title: 'No linked filename matched the referenced ' + artifact.label,
      detail:
        'Referenced in ' +
        citations.length +
        ' scanned passage(s). Check the exhibit inventory and original production.',
      limitations:
        'Filename matching does not establish that evidence is missing. The item may be under another name, outside this library, or never have existed.',
      citations,
      query:
        'motion to compel ' + artifact.label + ' criminal discovery obligation',
    });
  }
  return found;
}

const MONTHS: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

// Normalize formats so the same stamp written two ways (22:41 versus
// 10:41 PM, March 3 2024 versus 03/03/2024) is not reported as a conflict.
export function normalizeStamp(kind: 'date' | 'time', raw: string) {
  if (kind === 'time') {
    const match = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?/i.exec(
      raw
    );
    if (!match) return undefined;
    let hour = Number(match[1]);
    const minute = Number(match[2]);
    const second = match[3];
    const meridiem = match[4]?.replace(/\./g, '').toLowerCase();
    if (
      minute > 59 ||
      Number(second ?? 0) > 59 ||
      (meridiem ? hour < 1 || hour > 12 : hour > 23)
    )
      return undefined;
    if (!meridiem && hour < 13 && !match[1].startsWith('0')) return undefined;
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    return (
      hour * 60 + minute + 'min' + (second === undefined ? '' : ':' + second)
    );
  }
  const named = new RegExp(
    '(' + Object.keys(MONTHS).join('|') + ')\\s+(\\d{1,2}),?\\s+(\\d{4})',
    'i'
  ).exec(raw);
  const numeric = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(raw);
  if (!named && !numeric) return undefined;
  const year = Number(named?.[3] ?? numeric?.[3]);
  const month = named ? MONTHS[named[1].toLowerCase()] : Number(numeric?.[1]);
  const day = Number(named?.[2] ?? numeric?.[2]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day)
    return undefined;
  return [year, month, day].join('-');
}

const EVENTS = [
  'arrest',
  'search',
  'stop',
  'seizure',
  'interview',
  'interrogation',
  'warrant',
];
const datePattern =
  '(?:' +
  Object.keys(MONTHS).join('|') +
  ')' +
  /\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{4}/.source;
const timePattern = /\d{1,2}:\d{2}(?::\d{2})?(?:[ \t]*[ap]\.?m\b\.?)?/.source;
const stampPattern = '(' + datePattern + '|' + timePattern + ')';
const eventStamp = new RegExp(
  '\\b(' +
    EVENTS.join('|') +
    ')[ \\t]+(?:(?:ID|reference|number|no\\.?)[ \\t]+|#[ \\t]*)([a-z0-9][a-z0-9-]{0,63})[ \\t]+(?:occurred|happened|took place)[ \\t]+(?:on|at)[ \\t]+' +
    stampPattern +
    '(?![\\w:])(?:[ \\t]+(?:on|at)[ \\t]+' +
    stampPattern +
    '(?![\\w:]))?',
  'gi'
);

function keepPreciseTimes<T>(statements: [string, T][]) {
  const preciseMinutes = new Set(
    statements.flatMap(([value]) =>
      value.includes(':') ? [value.split(':')[0]] : []
    )
  );
  return statements.filter(([value]) => !preciseMinutes.has(value));
}

export function factConflicts(
  documents: ScanDocument[]
): Omit<IssueCandidate, 'id'>[] {
  type Statement = { stamp: string; citation: IssueCitation };
  const groups = new Map<
    string,
    {
      event: string;
      id: string;
      kind: 'date' | 'time';
      files: Map<string, Map<string, Statement>>;
    }
  >();
  for (const doc of documents)
    for (const passage of doc.passages)
      for (const match of passage.text.matchAll(eventStamp)) {
        const [, label, id, first, second] = match;
        const event = label.toLowerCase();
        for (const stamp of [first, second]) {
          if (!stamp) continue;
          const kind = stamp.includes(':') ? 'time' : 'date';
          const value = normalizeStamp(kind, stamp);
          if (value === undefined) continue;
          const key = [event, id.toLowerCase(), kind].join(':');
          const group = groups.get(key) ?? {
            event,
            id,
            kind,
            files: new Map<string, Map<string, Statement>>(),
          };
          groups.set(key, group);
          const statements =
            group.files.get(doc.sha256 ?? doc.id) ??
            new Map<string, Statement>();
          group.files.set(doc.sha256 ?? doc.id, statements);
          if (!statements.has(value))
            statements.set(value, {
              stamp,
              citation: {
                fileId: doc.id,
                fileName: doc.name,
                locator: passage.locator,
                excerpt: excerpt(passage.text, match.index),
              },
            });
        }
      }

  const found: Omit<IssueCandidate, 'id'>[] = [];
  for (const { event, id, kind, files } of groups.values()) {
    const statements = [...files.values()]
      .map(file => (kind === 'time' ? keepPreciseTimes([...file]) : [...file]))
      .filter(file => file.length === 1)
      .flat();
    const comparable =
      kind === 'time' ? keepPreciseTimes(statements) : statements;
    const distinct = new Map(comparable);
    if (distinct.size < 2) continue;
    const display = [...distinct.values()].map(statement => statement.stamp);
    found.push({
      kind: 'fact-conflict',
      title:
        'Different stated ' +
        kind +
        's for ' +
        event +
        ' ' +
        id +
        ': ' +
        display.join(' versus '),
      detail:
        'Different exhibits explicitly identify the same event and state different ' +
        kind +
        's.',
      limitations:
        'The scan requires a shared event identifier and explicit timestamp. Check the originals for identifier reuse, corrections, or context before treating the difference as a conflict.',
      citations: comparable.map(([, statement]) => statement.citation),
      query:
        'motion to suppress ' + event + ' inconsistent police reports ' + kind,
    });
  }
  return found;
}

const LEGAL_ANGLES: {
  key: string;
  cue: RegExp;
  context: RegExp;
  title: string;
  detail: string;
  query: string;
}[] = [
  {
    key: 'miranda-voluntariness',
    cue: /\b(?:interview|interrogat\w*|question(?:ed|ing)?|confession|statement)\b/i,
    context:
      /\b(?:custody|custodial|arrest|detain\w*|handcuff\w*|police station|miranda|waiv\w*|polygraph)\b/i,
    title: 'Police questioning may raise a Miranda or voluntariness angle',
    detail:
      'Scanned discovery references police questioning together with custody, detention, Miranda, waiver, or polygraph context.',
    query:
      'Miranda custody interrogation voluntariness suppression criminal defense',
  },
  {
    key: 'search-seizure-scope',
    cue: /\b(?:search|seizure|seized)\b/i,
    context: /\b(?:consent|warrant|scope|vehicle|phone|home|residence)\b/i,
    title: 'Search or seizure facts may raise a suppression angle',
    detail:
      'Scanned discovery references a search or seizure together with consent, warrant, scope, or protected-location context.',
    query: 'search seizure consent warrant scope suppression criminal defense',
  },
  {
    key: 'witness-impeachment',
    cue: /\b(?:witness|statement|interview|account|told|said)\b/i,
    context:
      /\b(?:inconsistent|changed|contradict\w*|prior statement|different account|recant\w*)\b/i,
    title: 'Witness account wording may support an impeachment angle',
    detail:
      'Scanned discovery references changing or inconsistent witness accounts. This does not itself verify a contradiction.',
    query:
      'prior inconsistent statements witness impeachment criminal defense cross examination',
  },
  {
    key: 'forensic-reliability',
    cue: /\b(?:lab|laboratory|dna|forensic|autopsy|toxicology|fingerprint)\b/i,
    context:
      /\b(?:report|result|analysis|chain of custody|testing|examiner|sample)\b/i,
    title:
      'Forensic material may raise reliability or chain-of-custody research',
    detail:
      'Scanned discovery references forensic testing, results, analysis, or samples that may require reliability and foundation review.',
    query:
      'forensic evidence reliability chain of custody criminal defense discovery expert',
  },
  {
    key: 'recording-authentication',
    cue: /\b(?:bodycam|body[- ]worn|video|recording|footage|audio)\b/i,
    context:
      /\b(?:missing|gap|starts|stops|timestamp|time stamp|clock|sync\w*|incomplete)\b/i,
    title:
      'Recording coverage may raise completeness or authentication research',
    detail:
      'Scanned discovery references recording coverage, timing, synchronization, starts, stops, or gaps.',
    query:
      'body camera recording completeness authentication criminal defense discovery',
  },
];

export function legalIssueAngles(
  documents: ScanDocument[]
): Omit<IssueCandidate, 'id'>[] {
  const found: Omit<IssueCandidate, 'id'>[] = [];
  for (const angle of LEGAL_ANGLES) {
    const citations: IssueCitation[] = [];
    for (const doc of documents) {
      for (const passage of doc.passages) {
        if (!angle.cue.test(passage.text) || !angle.context.test(passage.text))
          continue;
        const hit = angle.cue.exec(passage.text);
        citations.push({
          fileId: doc.id,
          fileName: doc.name,
          locator: passage.locator,
          excerpt: excerpt(passage.text, hit?.index ?? 0),
        });
      }
    }
    if (!citations.length) continue;
    found.push({
      kind: 'legal-angle',
      title: angle.title,
      detail:
        angle.detail +
        ' Review the cited passage in context before treating it as an issue.',
      limitations:
        'This deterministic keyword scan does not determine custody, consent, credibility, foundation, admissibility, or whether the legal elements are met. It only identifies record-grounded research angles.',
      citations,
      query: angle.query,
    });
  }
  return found;
}

function hash(text: string) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36);
}

const normalizedTitle = (text: string) =>
  text.trim().replace(/\s+/g, ' ').toLowerCase();

export function scanForUnstatedIssues(
  documents: ScanDocument[],
  identified: { charge: string; element: string }[] = []
): IssueCandidate[] {
  const known = new Set(
    identified.flatMap(row => [row.charge, row.element].map(normalizedTitle))
  );
  const machine = new Set<string>();
  for (const doc of documents)
    for (const passage of doc.passages)
      if (passage.machine) machine.add(doc.id + '\0' + passage.locator);
  return [
    ...missingEvidence(documents),
    // Unconfirmed readings are useful leads but cannot establish a factual
    // contradiction. Keep identical originals from voting twice.
    ...factConflicts(
      documents.map(doc => ({
        ...doc,
        passages: doc.passages.filter(p => !p.machine),
      }))
    ),
    ...defenseLeads(documents),
    ...legalIssueAngles(documents),
  ]
    .filter(candidate => !known.has(normalizedTitle(candidate.title)))
    .map(candidate => ({
      ...candidate,
      citations: candidate.citations.map(c =>
        machine.has(c.fileId + '\0' + c.locator)
          ? {
              ...c,
              context: [c.context, 'Machine reading · Check the original']
                .filter(Boolean)
                .join(' · '),
            }
          : c
      ),
      id: 'issue-' + hash(candidate.title),
    }));
}
