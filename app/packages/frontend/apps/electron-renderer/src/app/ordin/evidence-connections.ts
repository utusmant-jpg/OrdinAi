import {
  type CaseBrain,
  type CaseBrainCitation,
  type CaseBrainFact,
  isReadingMismatch,
} from '@affine/electron/ordin-case-brain';

import type { LibraryFile } from './workspace-state';

export function basisLabel(basis: CaseBrainFact['basis']) {
  switch (basis) {
    case 'observation':
      return 'Observation';
    case 'reported':
      return 'Reported statement';
    case 'inference':
      return 'Inference';
    default:
      return 'Basis unspecified';
  }
}

export type ConnectionNode = {
  id: string;
  label: string;
  kind: string;
  aliases?: string[];
  citations: CaseBrainCitation[];
  edges: Map<string, string>;
  counter?: CaseBrainCitation[];
};

const normal = (label: string) =>
  label.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

/** Construct a local adjacency index from the whole verified overview.
 * Co-occurrence in a file is navigable via the file node, never an inferred
 * relationship between people. Labels with ambiguous identity stay separate. */
export function evidenceConnections(
  brain: CaseBrain,
  files: Map<string, LibraryFile>
) {
  const nodes = new Map<string, ConnectionNode>();
  const identities = new Map<string, ConnectionNode | null>();
  const current = (citation: CaseBrainCitation) => {
    const file = files.get(citation.sourceId);
    return (
      citation.projectId === brain.projectId &&
      file?.projectId === brain.projectId &&
      (!citation.originalHash || citation.originalHash === file.sha256)
    );
  };
  const node = (
    id: string,
    label: string,
    kind: string,
    citations: CaseBrainCitation[] = []
  ): ConnectionNode => {
    const existing = nodes.get(id);
    if (existing) return existing;
    const item = {
      id,
      label,
      kind,
      citations,
      edges: new Map<string, string>(),
    };
    nodes.set(id, item);
    return item;
  };
  const connect = (
    from: ConnectionNode,
    to: ConnectionNode,
    outward: string,
    inward: string
  ) => {
    from.edges.set(to.id, outward);
    to.edges.set(from.id, inward);
  };
  const finding = (
    id: string,
    label: string,
    kind: string,
    citations: CaseBrainCitation[],
    counter: CaseBrainCitation[] = []
  ) => {
    if (
      !citations.length ||
      !citations.every(current) ||
      !counter.every(current)
    )
      return;
    const item = node(id, label, kind, citations);
    item.counter = counter;
    for (const c of [...citations, ...counter]) {
      const file = node(
        'file/' + c.sourceId,
        files.get(c.sourceId)?.name ?? c.sourceName,
        'Source'
      );
      if (counter.includes(c))
        connect(item, file, 'Contrary source', 'Counters');
      else connect(item, file, 'Cites', 'Cited by');
    }
    return item;
  };

  for (const person of brain.people) {
    const item = finding(
      'person/' + person.id,
      person.name,
      'Person',
      person.citations
    );
    if (!item) continue;
    item.aliases = person.aliases;
    for (const alias of [person.name, ...person.aliases]) {
      const key = normal(alias);
      const prior = identities.get(key);
      identities.set(key, prior === undefined || prior === item ? item : null);
    }
  }
  const endpoint = (name: string) => {
    const key = normal(name);
    return identities.get(key) ?? node('term/' + key, name, 'Mention');
  };
  for (const fact of brain.facts) {
    const item = finding(
      'fact/' + fact.id,
      fact.text,
      basisLabel(fact.basis),
      fact.citations
    );
    if (!item || !fact.link) continue;
    const { subject, relation, object } = fact.link;
    const phrase = normal([subject, relation, object].join(' '));
    if (!fact.citations.some(c => normal(c.quote).includes(phrase))) continue;
    connect(endpoint(subject), item, relation + ' → ' + object, 'Subject');
    connect(item, endpoint(object), relation, subject + ' → ' + relation);
  }
  for (const event of brain.timeline)
    finding(
      'event/' + event.id,
      event.when + ' · ' + event.text,
      'Event',
      event.citations
    );
  for (const issue of brain.questions)
    finding(
      'question/' + issue.id,
      issue.text,
      'Review lead',
      issue.citations,
      issue.counter
    );
  for (const conflict of brain.contradictions) {
    if (
      conflict.verification === 'dismissed' ||
      conflict.verification === 'pending'
    )
      continue;
    finding(
      'conflict/' + conflict.id,
      conflict.text,
      isReadingMismatch(conflict) ? 'Uncertain reading' : 'Potential conflict',
      conflict.citations
    );
  }
  return nodes;
}
