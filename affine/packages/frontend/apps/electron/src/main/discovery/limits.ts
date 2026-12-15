import {
  type DiscoveryPassage,
  type SourceFormat,
  type SourceStatus,
  validEvidenceRegion,
} from '../../shared/ordin-discovery';

export const MAX_PARSE_BYTES = 40 * 1024 * 1024;
export const MAX_TEXT = 2_000_000;
export const MAX_PASSAGES = 1000;
export const MAX_PASSAGE_TEXT = 12_000;
export type ExtractedSource = {
  sourceStatus: SourceStatus;
  passages: DiscoveryPassage[];
  coverageNotes?: string[];
};

export function sourceFormat(name: string): SourceFormat {
  const ext = name.toLowerCase().split('.').pop();
  if (['eml', 'zip', 'html', 'htm', 'ufdr'].includes(ext ?? ''))
    return 'container';
  if (ext === 'pdf' || ext === 'docx') return ext;
  if (ext === 'xlsx' || ext === 'xlsm') return 'spreadsheet';
  if (ext === 'jpg' || ext === 'jpeg' || ext === 'png' || ext === 'webp')
    return 'image';
  return [
    'txt',
    'md',
    'csv',
    'tsv',
    'log',
    'json',
    'jsonl',
    'vtt',
    'srt',
  ].includes(ext ?? '')
    ? 'text'
    : 'other';
}

export function validPassages(passages: DiscoveryPassage[]) {
  if (
    !Array.isArray(passages) ||
    !passages.length ||
    passages.length > MAX_PASSAGES
  )
    return false;
  let length = 0;
  const locators = new Set<string>();
  return passages.every(p => {
    if (
      !p ||
      typeof p.text !== 'string' ||
      !p.text.trim() ||
      p.text.length > MAX_PASSAGE_TEXT ||
      typeof p.locator !== 'string' ||
      !p.locator.trim() ||
      p.locator.length > 240 ||
      (p.visualRegion !== undefined && !validEvidenceRegion(p.visualRegion)) ||
      locators.has(p.locator)
    )
      return false;
    locators.add(p.locator);
    length += p.text.length;
    return length <= MAX_TEXT;
  });
}
