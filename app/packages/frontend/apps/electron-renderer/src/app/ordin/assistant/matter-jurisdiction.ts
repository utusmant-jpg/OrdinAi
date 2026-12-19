import type { LibraryFile, Project, WorkspaceState } from '../workspace-state';

const states = [
  ['alabama', 'Alabama'],
  ['alaska', 'Alaska'],
  ['arizona', 'Arizona'],
  ['arkansas', 'Arkansas'],
  ['california', 'California'],
  ['colorado', 'Colorado'],
  ['connecticut', 'Connecticut'],
  ['delaware', 'Delaware'],
  ['florida', 'Florida'],
  ['georgia', 'Georgia'],
  ['hawaii', 'Hawaii'],
  ['idaho', 'Idaho'],
  ['illinois', 'Illinois'],
  ['indiana', 'Indiana'],
  ['iowa', 'Iowa'],
  ['kansas', 'Kansas'],
  ['kentucky', 'Kentucky'],
  ['louisiana', 'Louisiana'],
  ['maine', 'Maine'],
  ['maryland', 'Maryland'],
  ['massachusetts', 'Massachusetts'],
  ['michigan', 'Michigan'],
  ['minnesota', 'Minnesota'],
  ['mississippi', 'Mississippi'],
  ['missouri', 'Missouri'],
  ['montana', 'Montana'],
  ['nebraska', 'Nebraska'],
  ['nevada', 'Nevada'],
  ['new hampshire', 'New Hampshire'],
  ['new jersey', 'New Jersey'],
  ['new mexico', 'New Mexico'],
  ['new york', 'New York'],
  ['north carolina', 'North Carolina'],
  ['north dakota', 'North Dakota'],
  ['ohio', 'Ohio'],
  ['oklahoma', 'Oklahoma'],
  ['oregon', 'Oregon'],
  ['pennsylvania', 'Pennsylvania'],
  ['rhode island', 'Rhode Island'],
  ['south carolina', 'South Carolina'],
  ['south dakota', 'South Dakota'],
  ['tennessee', 'Tennessee'],
  ['texas', 'Texas'],
  ['utah', 'Utah'],
  ['vermont', 'Vermont'],
  ['virginia', 'Virginia'],
  ['washington', 'Washington'],
  ['west virginia', 'West Virginia'],
  ['wisconsin', 'Wisconsin'],
  ['wyoming', 'Wyoming'],
  ['district of columbia', 'District of Columbia'],
] as const;

export const federalCircuits: Record<string, string> = {
  Maine: 'First Circuit',
  Massachusetts: 'First Circuit',
  'New Hampshire': 'First Circuit',
  'Rhode Island': 'First Circuit',
  Connecticut: 'Second Circuit',
  'New York': 'Second Circuit',
  Vermont: 'Second Circuit',
  Delaware: 'Third Circuit',
  'New Jersey': 'Third Circuit',
  Pennsylvania: 'Third Circuit',
  Maryland: 'Fourth Circuit',
  'North Carolina': 'Fourth Circuit',
  'South Carolina': 'Fourth Circuit',
  Virginia: 'Fourth Circuit',
  'West Virginia': 'Fourth Circuit',
  Louisiana: 'Fifth Circuit',
  Mississippi: 'Fifth Circuit',
  Texas: 'Fifth Circuit',
  Kentucky: 'Sixth Circuit',
  Michigan: 'Sixth Circuit',
  Ohio: 'Sixth Circuit',
  Tennessee: 'Sixth Circuit',
  Illinois: 'Seventh Circuit',
  Indiana: 'Seventh Circuit',
  Wisconsin: 'Seventh Circuit',
  Arkansas: 'Eighth Circuit',
  Iowa: 'Eighth Circuit',
  Minnesota: 'Eighth Circuit',
  Missouri: 'Eighth Circuit',
  Nebraska: 'Eighth Circuit',
  'North Dakota': 'Eighth Circuit',
  'South Dakota': 'Eighth Circuit',
  Alaska: 'Ninth Circuit',
  Arizona: 'Ninth Circuit',
  California: 'Ninth Circuit',
  Hawaii: 'Ninth Circuit',
  Idaho: 'Ninth Circuit',
  Montana: 'Ninth Circuit',
  Nevada: 'Ninth Circuit',
  Oregon: 'Ninth Circuit',
  Washington: 'Ninth Circuit',
  Colorado: 'Tenth Circuit',
  Kansas: 'Tenth Circuit',
  'New Mexico': 'Tenth Circuit',
  Oklahoma: 'Tenth Circuit',
  Utah: 'Tenth Circuit',
  Wyoming: 'Tenth Circuit',
  Alabama: 'Eleventh Circuit',
  Florida: 'Eleventh Circuit',
  Georgia: 'Eleventh Circuit',
  'District of Columbia': 'D.C. Circuit',
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export type MatterJurisdictionInference = {
  jurisdiction: string;
  basis: string;
};

function stateInference(text: string): MatterJurisdictionInference | undefined {
  const sample = text.slice(0, 300000);
  let best:
    | {
        index: number;
        inference: MatterJurisdictionInference;
      }
    | undefined;
  for (const [needle, label] of states) {
    const name = escape(needle).replace(/ /g, '\\s+');
    const strong = new RegExp(
      '(?:state|commonwealth|people)\\s+of\\s+' +
        name +
        '\\b|\\b' +
        name +
        '\\s+(?:supreme court|court of appeals|district court|county court|judicial district)\\b|\\b(?:in|for)\\s+the\\s+(?:state|commonwealth)\\s+of\\s+' +
        name +
        '\\b',
      'i'
    );
    const match = strong.exec(sample);
    if (match && (!best || match.index < best.index))
      best = {
        index: match.index,
        inference: {
          jurisdiction: label,
          basis: 'a state or court heading in the matter',
        },
      };
  }
  return best?.inference;
}

export function inferMatterJurisdictionText(
  text: string,
  options?: { metadataOnly?: boolean }
): MatterJurisdictionInference | undefined {
  const sample = text.slice(0, 300000);
  if (
    /\b(?:u\.?\s*s\.?|united states)\s+district court\b|\bfederal criminal\b/i.test(
      sample
    )
  ) {
    const district = sample.match(
      /\bdistrict of\s+([a-z\s]{4,40}?)(?=\s*(?:,|\n|\r|\.|:|;|$))/i
    );
    const districtText = district?.[1]
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    const state = states.find(([needle]) => needle === districtText)?.[1];
    return {
      jurisdiction: (state && federalCircuits[state]) || 'federal',
      basis: 'a federal court heading in the matter',
    };
  }
  const strong = stateInference(sample);
  if (strong) return strong;
  if (options?.metadataOnly) {
    const lower = sample.toLowerCase();
    let best:
      | {
          index: number;
          inference: MatterJurisdictionInference;
        }
      | undefined;
    for (const [needle, label] of states) {
      const match = new RegExp(
        '\\b' + escape(needle).replace(/ /g, '\\s+') + '\\b',
        'i'
      ).exec(lower);
      if (match && (!best || match.index < best.index))
        best = {
          index: match.index,
          inference: {
            jurisdiction: label,
            basis: 'matter metadata naming the state',
          },
        };
    }
    if (best) return best.inference;
  }
  return undefined;
}

export function inferMatterJurisdiction(
  project: Pick<Project, 'name' | 'jurisdiction'>,
  files: Pick<LibraryFile, 'name' | 'productionName' | 'productionPath'>[],
  passages: string[] = []
): MatterJurisdictionInference | undefined {
  if (project.jurisdiction?.trim())
    return {
      jurisdiction: project.jurisdiction.trim(),
      basis: 'the saved matter setting',
    };
  const metadata = [
    project.name,
    ...files.flatMap(file => [
      file.name,
      file.productionName ?? '',
      file.productionPath ?? '',
    ]),
  ].join('\n');
  return (
    inferMatterJurisdictionText(metadata + '\n' + passages.join('\n')) ??
    inferMatterJurisdictionText(metadata, { metadataOnly: true })
  );
}

const pendingInference = new Set<string>();
const attemptedInference = new Set<string>();

export async function inferAndPersistMatterJurisdiction(
  project: Pick<Project, 'id' | 'name' | 'jurisdiction'>,
  files: LibraryFile[],
  update: (apply: (previous: WorkspaceState) => WorkspaceState) => void,
  scanContent = false
) {
  const attemptKey =
    project.id +
    '\n' +
    files
      .map(file => [file.id, file.updatedAt, file.sourceStatus ?? ''].join(':'))
      .join(',');
  if (
    project.jurisdiction?.trim() ||
    pendingInference.has(project.id) ||
    attemptedInference.has(attemptKey)
  )
    return;
  const metadataInference = inferMatterJurisdiction(project, files);
  if (metadataInference) {
    persist(project.id, metadataInference.jurisdiction, update);
    return;
  }
  const api = window.ordinDiscovery;
  if (!scanContent || !api || !files.length) return;
  attemptedInference.add(attemptKey);
  pendingInference.add(project.id);
  try {
    const passages: string[] = [];
    for (const file of files.slice(0, 8)) {
      const read = api.readForQuery
        ? await api.readForQuery(project.id, file.id, [])
        : await api.read(project.id, file.id);
      if (read.ok)
        passages.push(
          ...read.value.passages
            .slice(0, 3)
            .map(passage => [passage.locator, passage.text].join('\n'))
        );
    }
    const inferred = inferMatterJurisdiction(project, files, passages);
    if (inferred) persist(project.id, inferred.jurisdiction, update);
  } catch {
    // Jurisdiction inference is opportunistic; research still works without it.
  } finally {
    pendingInference.delete(project.id);
  }
}

function persist(
  projectId: string,
  jurisdiction: string,
  update: (apply: (previous: WorkspaceState) => WorkspaceState) => void
) {
  update(previous => ({
    ...previous,
    projects: previous.projects.map(project =>
      project.id === projectId && !project.jurisdiction?.trim()
        ? { ...project, jurisdiction, updatedAt: Date.now() }
        : project
    ),
  }));
}
