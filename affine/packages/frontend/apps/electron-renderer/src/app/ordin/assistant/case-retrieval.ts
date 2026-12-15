import {
  accountedPdf,
  advanceTextLocation,
  caseExactPatterns,
  caseQueryLimits,
  type DiscoveryBridge,
  type DiscoveryFile,
  type DiscoveryPassage,
  type DiscoveryResult,
  type PdfCoverage,
  pdfProcessedThrough,
  type SourceStatus,
  textLocationLabel,
} from '@affine/electron/ordin-discovery';
import {
  isRecordingName,
  recordingCoverageLocator,
  recordingInspectionErrorLocator,
  recordingKind,
} from '@affine/electron/ordin-recordings';

import { fileKind } from '../file-kind';
import { counselSpeakers } from '../sections/recording-transcript';
import { isUnconfirmedSpeech } from '../speech-lead';
import {
  type CaseCitation,
  type LibraryFile,
  MAX_CASE_SOURCES,
  type ProjectSourceCounts,
  type SourceCoverage,
} from '../workspace-state';
import { relatedCasePassages } from './case-review';
import { responseStages, responseTerms, responseWeight } from './case-timeline';
import { caseIntroduction } from './source-follow-up';

export const MAX_FILES = MAX_CASE_SOURCES;
const MAX_EXCERPTS = 10;
/** Broad or summary questions need the whole picture, not the top ten hits. */
export const BROAD_EXCERPTS = 36;
const BROAD_CANDIDATES = 90;
const MAX_REVIEW_EXCERPTS = 40;
const REVIEW_WINDOWS = 12;
const EXCERPT_LENGTH = 1400;
type Occurrence = { pattern: RegExp; start: number; end: number };
type Excerpt = { text: string; offset: number; hits?: Occurrence[] };
type Candidate = CaseCitation & { id: string };
function exactTextLocator(locator: string, text: string, hit: Occurrence) {
  const start = /^Line (\d+), column (\d+)$/.exec(locator);
  if (!start) return;
  return textLocationLabel(
    advanceTextLocation(
      { line: Number(start[1]), column: Number(start[2]) },
      text.slice(0, hit.start)
    )
  );
}
type Document = {
  id: string;
  sha256?: string;
  name: string;
  projectId: string;
  passages: DiscoveryPassage[];
  pdfCoverage?: PdfCoverage;
  textLocations?: number;
  sourceStatus?: SourceStatus;
  coverageNotes?: string[];
};
const diagnosticPassage = (passage: DiscoveryPassage) =>
  passage.locator === recordingCoverageLocator ||
  passage.locator === recordingInspectionErrorLocator;
const contentPassages = (passages: DiscoveryPassage[]) =>
  passages.filter(passage => !diagnosticPassage(passage));
function recordingPreparation(doc: Document) {
  if (!isRecordingName(doc.name)) return undefined;
  const inspectionError = doc.passages.some(
    passage => passage.locator === recordingInspectionErrorLocator
  );
  const coverage = doc.passages.find(
    passage => passage.locator === recordingCoverageLocator
  );
  const counts = coverage
    ? /(\d+) of (\d+) planned checks/.exec(coverage.text)
    : undefined;
  const done = counts ? Number(counts[1]) : 0;
  const total = counts ? Number(counts[2]) : 0;
  const hasObservations = contentPassages(doc.passages).length > 0;
  return {
    done,
    total,
    inspectionError,
    complete: total > 0 && done >= total && !inspectionError,
    unprepared: done === 0 && !hasObservations && !inspectionError,
  };
}
function hasEvidencePassages(doc: Document) {
  return !!doc.textLocations || contentPassages(doc.passages).length > 0;
}
type Reader = (
  projectId: string,
  fileId: string
) => Promise<DiscoveryResult<Document>>;
export type CaseSelection = {
  projectId: string;
  fileIds: string[];
  wholeCase?: true;
};
export class RetrievalError extends Error {}
export class CaseSourceUnavailable extends RetrievalError {}
export async function originalIsCurrent(
  verify: DiscoveryBridge['verifyOriginal'],
  projectId: string,
  fileId: string
) {
  if (!verify) return false;
  try {
    const result = await verify(projectId, fileId);
    return result.ok && result.value === 'current';
  } catch {
    return false;
  }
}
export class NoMatchingPassages extends RetrievalError {
  constructor(
    message: string,
    readonly incomplete: boolean
  ) {
    super(message);
  }
}
function transcriptContent(text: string) {
  return text.replace(
    /^\s*(?:Local )?Machine transcript \((?:verify against original|test)\):\s*/i,
    ''
  );
}
export function casePassagePacket(
  sources: CaseCitation[],
  options?: { fileIds?: boolean }
) {
  // Compare original bytes within this matter, never similar names or OCR.
  const copies = new Map<string, { id: string; ref: string }>();
  const duplicateOf = sources.map((source, i) => {
    if (
      !source.projectId ||
      !source.sourceSha256 ||
      !/^[a-f0-9]{64}$/i.test(source.sourceSha256)
    )
      return undefined;
    const key = source.projectId + '|' + source.sourceSha256.toLowerCase();
    const first = copies.get(key);
    if (!first) copies.set(key, { id: source.sourceId, ref: 'S' + (i + 1) });
    else if (first.id !== source.sourceId) return first.ref;
    return undefined;
  });
  return sources.map((source, index) => ({
    ref: 'S' + (index + 1),
    ...(duplicateOf[index] && {
      provenance:
        'Byte-identical file to ' +
        duplicateOf[index] +
        '. Do not count it as independent corroboration.',
    }),
    ...(options?.fileIds ? { fileId: source.sourceId } : {}),
    file: source.sourceName,
    location: source.locator,
    ...(!source.counselSpeaker &&
      source.suggestedVoice && {
        possibleVoiceMatchOnSameTrack: source.suggestedVoice,
      }),
    ...(source.counselSpeaker && {
      counselSpeakerLabel: source.counselSpeaker,
    }),
    excerpt: isUnconfirmedSpeech(source)
      ? transcriptContent(source.text)
      : source.text,
    ...(isUnconfirmedSpeech(source) && { kind: 'machine-generated speech' }),
    ...(source.readingState &&
    source.readingState !== 'machine' &&
    source.readingState !== 'confirmed'
      ? {
          readingWarning:
            'Unresolved reading. State the uncertainty and do not assert disputed details.',
        }
      : {}),
    ...(source.coverageSample && {
      selection:
        'coverage sample included only because this file had no keyword match; it is not a search result',
    }),
    ...(source.filenameMatch && {
      selection:
        'filename match: this passage was included because the search identifier matches the file name, not because the file content contains it',
    }),
  }));
}
export function indexedCaseFiles(
  files: LibraryFile[],
  projectId?: string,
  includePreparingPdfs = false
) {
  return files.filter(
    file =>
      !!projectId &&
      file.projectId === projectId &&
      (file.sourceStatus === 'ready' ||
        file.sourceStatus === 'partial' ||
        (includePreparingPdfs && file.pdfCoverage?.state === 'indexing'))
  );
}
/** Search coverage is independent of certainty about individual readings. */
export function fullySearchable(file: LibraryFile) {
  if (file.pdfCoverage) return accountedPdf(file.pdfCoverage);
  if (isRecordingName(file.name)) {
    const progress = file.recordingProgress;
    return (
      !!progress &&
      progress.total > 0 &&
      progress.done >= progress.total &&
      !!file.passageCount
    );
  }
  if (file.imageOcr || file.sourceFormat === 'image') {
    const status = file.imageOcr ?? file.sourceStatus;
    return (status === 'ready' || status === 'partial') && !!file.passageCount;
  }
  return file.sourceStatus === 'ready';
}

export function projectSourceCounts(files: LibraryFile[]): ProjectSourceCounts {
  let searchable = 0,
    partial = 0;
  for (const file of files) {
    if (fullySearchable(file)) searchable++;
    else if (file.sourceStatus === 'partial' || file.sourceStatus === 'ready')
      partial++;
  }
  return {
    imported: files.length,
    searchable,
    partial,
    notSearchable: files.length - searchable - partial,
  };
}
export function omittedPdfPages(coverage: PdfCoverage) {
  const ranges: PdfCoverage['gaps'] = [
    ...coverage.gaps,
    ...(coverage.failedPages ?? []).map((page): [number, number] => [
      page,
      page,
    ]),
  ];
  const through = pdfProcessedThrough(coverage);
  if (coverage.pages !== null && through < coverage.pages)
    ranges.push([through + 1, coverage.pages]);
  if (coverage.failedPages?.length) ranges.sort(([a], [b]) => a - b);
  return ranges;
}

const stopWords = new Set(
  'a an and are as at be by can could did do does file for from had has have how in into is it me of on or our page pages please project report record said say she show tell than that the their them there these they this to was were what when where which who will with would you your question questions exact exactly cite cited citing citation citations passage passages indexed indexing index support supports supported answer only rather restrict restricted restricting use using distinguish limited copies verified original originals missing document documents type types proof material plainly infer first minute minutes second seconds distinct'.split(
    ' '
  )
);
function lexicalTokens(text: string) {
  const lower = text.toLowerCase();
  const base = lower.match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  const ordinary = [
    ...base,
    ...base
      .filter(token => token.length > 3 && token.endsWith('s'))
      .map(token => token.slice(0, -1)),
  ];
  const priority: string[] = [];
  // People often spell names or identifiers aloud letter by letter. Treat a
  // sequence such as N-I-C-K-O-L-E as both its letters and the joined word so
  // exact testimony remains searchable.
  for (const match of lower.matchAll(
    /(?<![\p{L}\p{N}'’])(?:\p{L}(?:[-\u2010-\u2015]\s*|\s+)){2,}\p{L}(?![\p{L}\p{N}])/gu
  ))
    priority.push(match[0].replace(/[^\p{L}\p{N}]/gu, ''));
  // Keep hyphenated identifiers such as W-2 or Le-Vel intact as well as
  // split into their ordinary word parts.
  for (const match of lower.matchAll(
    /(?<![\p{L}\p{N}])[\p{L}\p{N}]+(?:[-\u2010-\u2015][\p{L}\p{N}]+)+(?![\p{L}\p{N}])/gu
  ))
    priority.push(match[0]);
  return [...new Set([...priority, ...ordinary])];
}
function words(text: string) {
  return lexicalTokens(text)
    .filter(
      word => word.length <= caseQueryLimits.termLength && !stopWords.has(word)
    )
    .slice(0, caseQueryLimits.terms);
}
function queryTermWeights(query: string, terms: string[]) {
  const capitalized = new Set(
    [
      ...query.matchAll(/(?<![\p{L}\p{N}])[\p{Lu}][\p{Ll}]+(?![\p{L}\p{N}])/gu),
    ].map(match => match[0].toLowerCase())
  );
  return new Map(
    terms.map(term => [
      term,
      1 +
        (capitalized.has(term)
          ? 1
          : /[-\u2010-\u2015\p{N}]/u.test(term)
            ? 1
            : term.length >= 8
              ? 0.5
              : 0),
    ])
  );
}
function namesExactFile(query: string, title: string) {
  if (!title || !query.toLowerCase().includes(title.toLowerCase()))
    return false;
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    '(?:^|[^\\p{L}\\p{N}])' + escaped + '(?=$|[^\\p{L}\\p{N}])',
    'iu'
  ).test(query);
}
function namesExhibit(query: string, title: string) {
  const stem = title.replace(/\.[^.]+$/, '');
  const names = [title];
  if (stem.length >= 2 && !stopWords.has(stem)) names.push(stem);
  return names.some(name => namesExactFile(query, name));
}
function withoutExactNames(query: string, names: string[]) {
  let cleaned = query;
  for (const name of names
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)) {
    if (!cleaned.toLowerCase().includes(name.toLowerCase())) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(
      new RegExp(
        '(?:^|[^\\p{L}\\p{N}])' + escaped + '(?=$|[^\\p{L}\\p{N}])',
        'giu'
      ),
      ' '
    );
  }
  return cleaned;
}
type MediaPassage = { locator: string; text: string };
function mediaPassageKind(passage: MediaPassage) {
  if (/^Audio\b/i.test(passage.locator) || isUnconfirmedSpeech(passage))
    return 'audio';
  if (
    /^(?:Frame at|Image)\b/i.test(passage.locator) ||
    /^(?:Sampled frame,\s*)?machine observation\s*\(/i.test(passage.text)
  )
    return 'visual';
  return undefined;
}
function fileMediaKind(name: string) {
  const kind = recordingKind(name);
  if (kind) return kind;
  if (/\.(?:png|jpe?g|webp|tif?f|bmp)$/i.test(name)) return 'image';
  return 'document';
}
function fileMediaRestriction(query: string) {
  if (
    /\bvideo exhibits?\b[^.\n]{0,80}\brather than\b/i.test(query) ||
    /\b(?:restrict(?:ed|ing)?|only|just)\b[^.\n]{0,40}\bvideo exhibits?\b/i.test(
      query
    )
  )
    return 'video';
  if (
    /\baudio exhibits?\b[^.\n]{0,80}\brather than\b/i.test(query) ||
    /\b(?:restrict(?:ed|ing)?|only|just)\b[^.\n]{0,40}\baudio exhibits?\b/i.test(
      query
    )
  )
    return 'audio';
  return undefined;
}
function recordingRestrictionText(query: string) {
  const match = query.match(
    /(?:^\s*only\s+|(?:\bjust\s+(?:use|using)|\b(?:using|use|from|through|with)\s+(?:only|just)|\brestrict(?:ed|ing)?\s+to|\blimited\s+to)\s+)(.{1,120}?)(?=$|[,.?]|\b(?:for|about|regarding|concerning)\b|\bto\s+(?:answer|describe|explain|summarize|tell|show|determine)\b)/i
  );
  return match?.[1] ?? '';
}

function hasComparisonCue(query: string) {
  return /\b(?:compare|comparison|versus|vs\.?|against|alongside|along\s+with|together|across\s+modalities|cross-modal|both|combine|combined|as\s+well\s+as)\b/i.test(
    query
  );
}

// Plan the scan using catalog metadata before opening (and verifying) any
// originals. A topic, a partial filename, or a reference in another document
// should never turn an open search into a single-file search.
function exhibitPlan(question: string, files: Map<string, DiscoveryFile>) {
  const explicit = new Map<string, string>();
  const references = new Set<string>();
  const aliases = new Set<string>();
  const timed = temporalCues(question).exact !== undefined;
  const compare = hasComparisonCue(question);
  const lower = question.toLowerCase();
  for (const file of files.values()) {
    const title = file.name.toLowerCase();
    if (lower.includes(title) && namesExactFile(lower, title)) {
      explicit.set(file.id, title);
      references.add(file.id);
      continue;
    }
    if (!timed && !compare) continue;
    // Common date prefixes on recordings are omitted in natural questions.
    const alias = title
      .replace(/\.[^.]+$/, '')
      .replace(/^\d{4}[-_]\d\d[-_]\d\d[ _-]+/, '');
    if (
      /\p{L}[ _-]+\p{L}/u.test(alias) &&
      lower.includes(alias) &&
      namesExactFile(lower, alias)
    ) {
      references.add(file.id);
      aliases.add(alias);
    }
  }
  const reduced = withoutExactNames(question, [...new Set(explicit.values())]);
  const separateSources =
    /\b(?:elsewhere|other (?:files?|reports?|exhibits?|sources?|records?)|across (?:the|all)|entire (?:case|project)|whole (?:case|matter)|mentions?|mentions of|references? to|refers? to)\b/i.test(
      reduced
    );
  const multi =
    compare ||
    /\b(?:discrepanc\w*|contradict\w*|conflict\w*|corroborat\w*|differ\w*|consistent with|match(?:es)?|agree(?:s)? with)\b/i.test(
      reduced
    );
  const extra =
    /\b(?:pdf|affidavits?|reports?|images?|videos?|recordings?|audio|documents?|exhibits?|photos?|statements?|transcripts?)\b/i.test(
      reduced
    );
  const directed =
    /\b(?:in|of|on|from|use|using|only|read|summari[sz]e|explain|describe|review|analy[sz]e|inspect|open|look at|according to|what does|what did)\b/i.test(
      reduced
    );
  const scopeExplicit =
    explicit.size &&
    !separateSources &&
    (multi
      ? new Set(explicit.values()).size >= 2 && !extra
      : directed || timed) &&
    explicit.size === references.size;
  const scopeTimed =
    timed &&
    !multi &&
    !separateSources &&
    !explicit.size &&
    references.size === 1 &&
    [...references].every(id => isRecordingName(files.get(id)?.name ?? ''));
  const paired =
    aliases.size === 2 &&
    !explicit.size &&
    !separateSources &&
    /^\s*(?:\/deep\s+)?(?:please\s+)?compare\s+(?:the\s+)?(?:and|with|to|against|versus)\s*(?:the\s*)?[.?!]/i.test(
      withoutExactNames(question, [...aliases])
    );
  return {
    references,
    reduced,
    focused: scopeExplicit
      ? new Set(explicit.keys())
      : scopeTimed || paired
        ? references
        : new Set<string>(),
  };
}

function focusedMediaFileIds(
  query: string,
  files: Iterable<{ id: string; name: string }>,
  terms: string[]
) {
  // A singular named recording reference is an exhibit restriction, but a
  // cross-modal question that merely mentions that recording is not. Merely
  // naming a witness is not enough: the question must refer to a recording or
  // explicitly name the recording file before other witnesses' exhibits may be
  // excluded.
  const allFiles = [...files];
  const mediaFiles = allFiles.filter(file => {
    const kind = fileMediaKind(file.name);
    return kind === 'audio' || kind === 'video';
  });
  const explicitlyNamed = mediaFiles.some(file =>
    namesExactFile(query, file.name.toLowerCase())
  );
  const comparisonQuery = withoutExactNames(
    query,
    mediaFiles.flatMap(file => {
      const title = file.name.toLowerCase();
      return [title, title.replace(/\.[^.]+$/, '')];
    })
  );
  if (
    !explicitlyNamed &&
    !/\b(?:audio|audios|sound|speech|transcript|recording|recordings|video|videos|clip|clips)\b/i.test(
      query
    )
  )
    return new Set<string>();
  const comparisonCue = hasComparisonCue(query);
  if (
    comparisonCue &&
    /\b(?:pdf|pdfs|image|images|bodycam|video|videos|document|documents|report|reports)\b/i.test(
      comparisonQuery
    ) &&
    (explicitlyNamed ||
      /\b(?:audio|sound|speech)\b|\.(?:m4a|mp3|wav|aac|flac|ogg|aiff?|aifc|wma|w64|sph|sphere|nist|opus|oga|mka)\b/i.test(
        comparisonQuery
      ))
  )
    return new Set<string>();
  const properTerms = new Set(
    [
      ...query.matchAll(/(?<![\p{L}\p{N}])[\p{Lu}][\p{Ll}]+(?![\p{L}\p{N}])/gu),
    ].map(match => match[0].toLowerCase())
  );
  const restrictionText = recordingRestrictionText(query);
  const restrictiveReference = restrictionText.length > 0;
  const restrictionTerms = restrictiveReference ? words(restrictionText) : [];
  const focused: string[] = [];
  for (const file of mediaFiles) {
    const title = file.name.toLowerCase();
    const explicit = namesExactFile(query, title);
    const titleTokens = new Set(title.match(/[\p{L}\p{N}]{2,}/gu) ?? []);
    const matchTerms = restrictiveReference ? restrictionTerms : terms;
    const matches = matchTerms.filter(
      term =>
        (properTerms.has(term) || restrictiveReference) &&
        term.length >= 4 &&
        !genericFilenameTerms.has(term) &&
        titleTokens.has(term)
    );
    if (explicit || new Set(matches).size >= (restrictiveReference ? 1 : 2))
      focused.push(file.id);
  }
  if (focused.length === 1) {
    const namesAnotherExhibit = allFiles.some(file => {
      if (file.id === focused[0]) return false;
      const title = file.name.toLowerCase();
      return (
        namesExactFile(query, title) ||
        (comparisonCue && namesExhibit(query, title))
      );
    });
    if (!namesAnotherExhibit) return new Set(focused);
  }
  return new Set<string>();
}

function mediaCues(query: string) {
  return {
    audio:
      /\b(?:audio|sound|speech|spoken|transcript|quote|heard?|voice|words?|say|said|told)\b/i.test(
        query
      ),
    visual:
      /\b(?:image|frame|video|visible|visual|see|seen|saw|shown?|photo|picture|display(?:ed)?)\b/i.test(
        query
      ),
    nonSpeech: /\bnon[-\s]?speech\b|\bsound effects?\b/i.test(query),
  };
}
const numberWords: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
export function temporalCues(query: string) {
  const first =
    /\bfirst\s+(?:(\d+(?:\.\d+)?)|(one|two|three|four|five|six|seven|eight|nine|ten))\s*(minutes?|mins?|seconds?|secs?)\b/i.exec(
      query
    );
  const firstValue = first?.[1]
    ? Number(first[1])
    : first?.[2]
      ? numberWords[first[2].toLowerCase()]
      : undefined;
  const firstWindow = firstValue
    ? firstValue * (/min/i.test(first?.[3] ?? '') ? 60 : 1)
    : undefined;
  const times: { exact: number; wholeSecond: boolean }[] = [];
  for (const stamp of query.matchAll(
    /(?<![\d:])(?:(\d+):)?(\d{1,3}):([0-5]\d)(?:\.(\d+))?(?!\d|\.\d|:\d|\s*[ap]\.?m\b)/gi
  )) {
    if (stamp[1] && Number(stamp[2]) > 59) continue;
    const exact =
      Number(stamp[1] ?? 0) * 3600 +
      Number(stamp[2]) * 60 +
      Number(stamp[3]) +
      Number('0.' + (stamp[4] ?? '0'));
    if (!Number.isFinite(exact) || times.some(t => t.exact === exact)) continue;
    times.push({ exact, wholeSecond: !stamp[4] });
    if (times.length === BROAD_EXCERPTS) break;
  }
  return {
    firstWindow,
    exact: times.at(0)?.exact,
    wholeSecond: !!times.at(0)?.wholeSecond,
    times,
  };
}
export function locatorInterval(locator: string) {
  const match =
    /^(?:Audio|Frame at) (?:(\d+):)?(\d{1,2}):(\d{2}(?:\.\d+)?)(?:[–-](?:(\d+):)?(\d{1,2}):(\d{2}(?:\.\d+)?))?/i.exec(
      locator
    );
  if (!match) return undefined;
  const start =
    Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  const end = match[6]
    ? Number(match[4] ?? 0) * 3600 + Number(match[5]) * 60 + Number(match[6])
    : start;
  return { start, end };
}
function scoreAt(
  time: { exact: number; wholeSecond: boolean },
  interval: { start: number; end: number }
) {
  // A displayed 01:23 includes speech starting at 01:23.140.
  // Prefer the new segment over one ending at the requested boundary.
  if (interval.start === time.exact) return 120;
  if (
    time.wholeSecond &&
    interval.start > time.exact &&
    interval.start < time.exact + 1
  )
    return 110;
  return interval.start < time.exact && time.exact < interval.end ? 100 : 0;
}
function temporalScore(
  cues: ReturnType<typeof temporalCues>,
  passage: MediaPassage
) {
  if (!cues.times.length && cues.firstWindow === undefined) return 0;
  const interval = locatorInterval(passage.locator);
  if (!interval) return 0;
  let score =
    cues.firstWindow !== undefined && interval.start < cues.firstWindow
      ? 10
      : 0;
  for (const time of cues.times)
    score = Math.max(score, scoreAt(time, interval));
  return score;
}
const genericFilenameTerms = new Set(
  'audio video image images frame frames recording recordings interview interviews transcript transcripts file files exhibit exhibits message messages text texts photo photos picture pictures document documents pdf mp4 m4a jpg jpeg png'.split(
    ' '
  )
);
function filenameScore(titleTokens: Set<string>, matched: string[]) {
  const matches = matched.filter(term => titleTokens.has(term));
  const distinctive = matches.filter(
    term => term.length >= 4 && !genericFilenameTerms.has(term)
  );
  return matches.length * 2 + distinctive.length * 6;
}
function spellingAnswerScore(query: string, text: string) {
  if (!/\bspell(?:ing|t)?\b/i.test(query)) return 0;
  return /(?<![\p{L}\p{N}'’])(?:\p{L}[-\u2010-\u2015]\s*){2,}\p{L}(?![\p{L}\p{N}])/u.test(
    text
  )
    ? 8
    : 0;
}
function mediaScore(
  cues: ReturnType<typeof mediaCues>,
  passage: MediaPassage,
  named: boolean,
  temporal: ReturnType<typeof temporalCues>
) {
  const kind = mediaPassageKind(passage);
  if (!kind) return 0;
  const boost = named ? 20 : 2;
  let score = temporalScore(temporal, passage);
  if (cues.audio && kind === 'audio') score += boost;
  if (cues.visual && kind === 'visual') score += boost;
  if (cues.nonSpeech) {
    const soundObservation =
      /\bnon-speech sound\b/i.test(passage.locator) ||
      /machine sound observation/i.test(passage.text);
    if (kind === 'audio' && soundObservation) score += boost * 3;
    else if (kind === 'audio' && isUnconfirmedSpeech(passage)) score -= boost;
  }
  if (named && cues.audio !== cues.visual) {
    if (cues.audio && kind === 'visual') score -= boost;
    if (cues.visual && kind === 'audio') score -= boost;
  }
  return score;
}
// Retain short qualifying clauses at excerpt boundaries. A fixed cut can
// change an answer ("consecutive to the …"). Locators remain offsets into
// the source string, including the extension.
function finishSentence(text: string, end: number, limit: number) {
  if (end >= limit) return limit;
  if (/[.!?]["’”')\]]?\s*$/u.test(text.slice(Math.max(0, end - 8), end)))
    return end;
  const tail = text.slice(end, Math.min(limit, end + 240));
  const boundary = /[.!?]["’”')\]]?(?=\s|$)/u.exec(tail);
  return boundary ? end + boundary.index + boundary[0].length : end;
}

function rulingTarget(query: string) {
  if (
    !/\b(?:ruled?|ruling|decid(?:ed?)?|held|outcome|decision|grant(?:ed)?|den(?:y|ied)|disposition)\b/i.test(
      query
    )
  )
    return undefined;
  const topics = words(query)
    .filter(word => word.length >= 6)
    .map(word => word.slice(0, 6));
  return (title: string, text: string) => {
    if (!/\b(?:order|decision|judgment|opinion|ruling)\b/i.test(title))
      return 0;
    const related = topics.some(topic => title.includes(topic));
    const disposition =
      /\b(?:hereby|motion (?:is|was)|ordered(?: and adjudged)?|petition (?:is|was)|application (?:is|was))\s+(?:therefore\s+)?(?:granted|denied|dismissed|allowed|overruled|sustained|affirmed|reversed)\b/i.test(
        text
      );
    return (related ? 16 : 0) + (disposition ? 24 : 0);
  };
}
/** Match page coordinates and numbered fields separately from term frequency.
 * A mention of "page 4" on a cover sheet should not outrank the actual page.
 */
function documentTarget(query: string) {
  const pages = new Set(
    [...query.matchAll(/\b(?:page|pg\.?|p\.)\s*#?\s*(\d{1,6})\b/gi)].map(
      match => Number(match[1])
    )
  );
  const fields = [
    ...query.matchAll(/\b(?:q(?:uestion)?|item|field)\s*#?\s*(\d{1,5})\b/gi),
  ]
    .slice(0, 8)
    .map(match => Number(match[1]));
  const fieldPattern = fields.length
    ? new RegExp(
        '(?:^|\\n|\\b(?:question|q|item|field)\\s*#?)\\s*(?:' +
          fields.join('|') +
          ')(?=[.,):\\s]|$)',
        'i'
      )
    : undefined;
  return (locator: string, excerpt: string) => {
    if (!pages.size && !fieldPattern) return 0;
    const page = /^(?:(?:OCR|AI)\s+)?Page\s+(\d+)\b/i.exec(locator);
    if (!page) return 0;
    const pageScore = pages.has(Number(page[1])) ? 28 : 0;
    return pageScore + (fieldPattern?.test(excerpt) ? 18 : 0);
  };
}

function* exactChunks(
  text: string,
  patterns: RegExp[],
  exactHit?: DiscoveryPassage['exactHit']
): Iterable<Excerpt> {
  const occurrences: Occurrence[] = [];
  const offsets = new Set<number>();
  for (const pattern of patterns) {
    // A repeated short phrase can otherwise produce thousands of almost
    // identical windows, each carrying hundreds of overlapping occurrences.
    // Coalesce dense runs while retaining the first and last match and a
    // generous overlap. A row-specific location always takes precedence.
    let lastStart = -Infinity;
    let pending: Occurrence | undefined;
    const retain = (hit: Occurrence) => {
      lastStart = hit.start;
      occurrences.push(hit);
      offsets.add(
        Math.min(
          Math.max(
            0,
            hit.start - Math.min(450, EXCERPT_LENGTH - (hit.end - hit.start))
          ),
          Math.max(0, text.length - EXCERPT_LENGTH)
        )
      );
    };
    for (const match of text.matchAll(pattern)) {
      if (match[0].length > EXCERPT_LENGTH) continue;
      const end = match.index + match[0].length;
      if (exactHit && (match.index !== exactHit.start || end !== exactHit.end))
        continue;
      const hit = { pattern, start: match.index, end };
      if (
        occurrences.length >= 128 &&
        match.index - lastStart < 350 &&
        end - lastStart <= 900
      ) {
        pending = hit;
        continue;
      }
      if (pending && match.index - lastStart > 700) retain(pending);
      pending = undefined;
      retain(hit);
    }
    if (pending) retain(pending);
  }
  occurrences.sort((a, b) => a.start - b.start);
  let first = 0;
  for (const offset of [...offsets].sort((a, b) => a - b)) {
    const end = offset + EXCERPT_LENGTH;
    while (first < occurrences.length && occurrences[first].start < offset)
      first++;
    const hits: Occurrence[] = [];
    for (
      let i = first;
      i < occurrences.length && occurrences[i].start < end;
      i++
    ) {
      if (occurrences[i].end <= end) hits.push(occurrences[i]);
    }
    yield { offset, text: text.slice(offset, end), hits };
  }
}

function* chunks(text: string, from = 0, to = text.length): Iterable<Excerpt> {
  for (let offset = from; offset < to;) {
    let end = Math.min(to, offset + EXCERPT_LENGTH);
    if (end < to) {
      const space = text.lastIndexOf(' ', end - 1);
      if (space > offset + EXCERPT_LENGTH / 2) end = space + 1;
      else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      end = finishSentence(text, end, to);
    }
    const excerpt = text.slice(offset, end);
    if (excerpt.trim()) yield { text: excerpt, offset };
    offset = end;
  }
}

// Letterhead, running headers and footers repeat on every page of a report
// and across a production. They match many questions (agency names, "Page 3
// of 12") while saying nothing about the case, so they are kept out of
// scoring and trimmed from the edges of excerpts. Excerpts stay contiguous
// slices of the original passage so citations still point at real text.
const pageMarker =
  /^(?:page\s*\d+(?:\s*(?:of|\/)\s*\d+)?|\d+\s*(?:of|\/)\s*\d+|\(?\s*page\s*\d+\s*\)?)$/i;
const edgeNumber = /^[-–—(\s]*\d{1,4}[-–—)\s]*$/;
function lineKey(line: string) {
  const key = line
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
  return key.length >= 3 && key.length <= 160 ? key : undefined;
}
const crossFileBoilerplate = new Map<
  string,
  { lines: Set<string>; files: Map<string, Set<string>> }
>();
const CROSS_FILE_MINIMUM = 4;
/** Forget learned cross-file boilerplate (tests and matter deletion). */
export function resetCaseBoilerplate() {
  crossFileBoilerplate.clear();
}
function projectBoilerplate(projectId: string) {
  let entry = crossFileBoilerplate.get(projectId);
  if (!entry) {
    if (crossFileBoilerplate.size >= 20) {
      const oldest = crossFileBoilerplate.keys().next().value;
      if (oldest !== undefined) crossFileBoilerplate.delete(oldest);
    }
    entry = { lines: new Set(), files: new Map() };
    crossFileBoilerplate.set(projectId, entry);
  }
  return entry;
}
function edgeLines(text: string) {
  const lines = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  return [...lines.slice(0, 3), ...lines.slice(-3)];
}
/**
 * Lines that repeat across the pages of one document, or at the top or bottom
 * of pages in several documents of the same matter.
 */
export function documentBoilerplate(
  projectId: string,
  fileId: string,
  passages: readonly MediaPassage[]
) {
  const textual = passages.filter(passage => !mediaPassageKind(passage));
  const counts = new Map<string, number>();
  // Only lines at the top or bottom of a multi-line page count: a page that
  // is one short line is content, however often it repeats.
  for (const passage of textual) {
    const keys = new Set<string>();
    for (const line of edgeLines(passage.text)) {
      const key = lineKey(line);
      if (key) keys.add(key);
    }
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const minimum =
    textual.length >= 3
      ? Math.max(3, Math.ceil(textual.length * 0.3))
      : Infinity;
  const project = projectBoilerplate(projectId);
  const result = new Set(project.lines);
  for (const [key, count] of counts) if (count >= minimum) result.add(key);
  // Learn page-edge lines shared by several files of this matter.
  if (project.files.size < 20000)
    for (const passage of textual.slice(0, 40))
      for (const line of edgeLines(passage.text)) {
        const key = lineKey(line);
        if (!key || !/\p{L}{4}/u.test(key)) continue;
        let files = project.files.get(key);
        if (!files) {
          files = new Set();
          project.files.set(key, files);
        }
        files.add(fileId);
        if (files.size >= CROSS_FILE_MINIMUM) {
          project.lines.add(key);
          result.add(key);
        }
      }
  return result;
}
function boilerplateLine(line: string, boilerplate: Set<string>) {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (pageMarker.test(trimmed)) return true;
  const key = lineKey(trimmed);
  return !!key && boilerplate.has(key);
}
/** The part of a passage between its repeated header and footer lines. */
export function contentRange(text: string, boilerplate: Set<string>) {
  const edge = (line: string) =>
    !line.trim() ||
    edgeNumber.test(line.trim()) ||
    boilerplateLine(line, boilerplate);
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf('\n', start);
    const lineEnd = newline < 0 ? text.length : newline;
    if (!edge(text.slice(start, lineEnd))) break;
    start = newline < 0 ? text.length : newline + 1;
  }
  let end = text.length;
  while (end > start) {
    const newline = text.lastIndexOf('\n', end - 1);
    const lineStart = newline < start ? start : newline + 1;
    if (!edge(text.slice(lineStart, end))) break;
    end = newline < start ? start : newline;
  }
  // A passage of nothing but boilerplate has no content to excerpt.
  return end > start ? { start, end } : { start: 0, end: 0 };
}
/** Text used for scoring, without repeated header, footer and page lines. */
export function scoringText(text: string, boilerplate: Set<string>) {
  if (!text.includes('\n'))
    return boilerplateLine(text, boilerplate) ? '' : text;
  return text
    .split('\n')
    .filter(line => !boilerplateLine(line, boilerplate))
    .join('\n');
}
const broadQuestion =
  /\b(?:summari[sz]e|summary|overview|what happened|walk (?:me|us) through|timeline|chronolog\w*|sequence of events|everything|tell (?:me|us) about|describe (?:the )?(?:case|incident|events?|scene)|who said what|who (?:is |was )?involved|each person|accounts disagree|missing from (?:the )?discovery|all (?:of )?the (?:evidence|statements|witnesses|officers|videos|recordings|reports))\b/i;
/**
 * A broad or summary question gets a larger packet spread over files and
 * kinds of evidence. A precise lookup keeps the small focused packet.
 */
export function wantsBroadCaseAnswer(question: string) {
  return (
    (caseIntroduction.test(question) || broadQuestion.test(question)) &&
    !/"[^"\r\n]+"|“[^”\r\n]+”/.test(question)
  );
}
const kindOrder = ['document', 'video', 'audio', 'image'] as const;
/**
 * Round-robin the ranked hits over files, rotating kinds of evidence, so no
 * single report fills the packet.
 */
function diversify<T extends { sourceId: string; sourceName: string }>(
  hits: T[],
  limit: number
) {
  const byFile = new Map<string, T[]>();
  for (const hit of hits) {
    const list = byFile.get(hit.sourceId);
    if (list) list.push(hit);
    else byFile.set(hit.sourceId, [hit]);
  }
  const byKind = new Map<string, T[][]>();
  for (const list of byFile.values()) {
    const kind = fileMediaKind(list[0].sourceName);
    byKind.set(kind, [...(byKind.get(kind) ?? []), list]);
  }
  const files: T[][] = [];
  for (let index = 0; files.length < byFile.size; index++)
    for (const kind of kindOrder) {
      const list = byKind.get(kind)?.[index];
      if (list) files.push(list);
    }
  const result: T[] = [];
  for (let round = 0; result.length < limit; round++) {
    let added = false;
    for (const list of files) {
      if (result.length >= limit) break;
      if (list[round]) {
        result.push(list[round]);
        added = true;
      }
    }
    if (!added) break;
  }
  return result;
}

export function citationHash(hash?: string) {
  return hash && /^[0-9a-f]{64}$/i.test(hash) ? { sourceSha256: hash } : {};
}

export function citationOrigin(
  passage: DiscoveryPassage,
  file?: Pick<DiscoveryFile, 'sha256'>
) {
  const r = passage.reading;
  const hash = r?.originalSha256 ?? file?.sha256;
  return {
    ...citationHash(hash),
    ...(r
      ? {
          readingId: r.readingId,
          readingState:
            r.review?.decision === 'confirmed'
              ? ('confirmed' as const)
              : r.state,
        }
      : {}),
  };
}

// A short file overview should span the exhibit. Select time-distributed
// speech and images separately so hundreds of frames cannot bury speech.
function overviewExcerpts(doc: Document, file?: DiscoveryFile): CaseCitation[] {
  const passages = contentPassages(doc.passages).filter(p => p.text.trim());
  const recording = isRecordingName(doc.name);
  const start = (p: DiscoveryPassage) => locatorInterval(p.locator)?.start ?? 0;
  if (recording) passages.sort((a, b) => start(a) - start(b));
  const chosen = new Map<DiscoveryPassage, number>();
  function sample(group: DiscoveryPassage[], limit: number, budget: number) {
    const count = Math.min(limit, group.length);
    if (!count) return;
    const selected = Array.from(
      { length: count },
      (_, i) =>
        group[Math.round((i * (group.length - 1)) / Math.max(1, count - 1))]
    );
    // Give long transcript intervals the space left by short utterances.
    selected.sort((a, b) => a.text.length - b.text.length);
    selected.forEach((p, i) => {
      const take = Math.min(p.text.length, Math.floor(budget / (count - i)));
      chosen.set(p, take);
      budget -= take;
    });
  }
  if (recording) {
    // Prefer one substantial speech passage per time window. Whisper can
    // alternate long chunks with many short fragments in the same minute.
    const speech = passages.filter(p => mediaPassageKind(p) === 'audio');
    const bins = new Map<number, DiscoveryPassage>();
    const windowSize = Math.max(
      1,
      ((speech.length ? start(speech[speech.length - 1]) : 0) + 1) / 32
    );
    for (const p of speech) {
      const bin = Math.floor(start(p) / windowSize);
      if ((bins.get(bin)?.text.length ?? 0) < p.text.length) bins.set(bin, p);
    }
    const spoken = speech.length <= 32 ? speech : [...bins.values()];
    sample(spoken, 32, 26000);
    sample(
      passages.filter(p => mediaPassageKind(p) === 'visual'),
      16,
      8000
    );
    if (!chosen.size) sample(passages, 20, 20000);
  } else sample(passages, 24, 26000);
  return passages
    .filter(p => chosen.has(p))
    .map(p => {
      const end = chosen.get(p) ?? 0;
      return {
        sourceId: doc.id,
        sourceName: doc.name,
        projectId: doc.projectId,
        locator:
          end < p.text.length ? p.locator + ', characters 1–' + end : p.locator,
        text: p.text.slice(0, end),
        ...citationOrigin(p, doc.sha256 ? doc : file),
        ...(isUnconfirmedSpeech(p) ? { unconfirmedSpeech: true as const } : {}),
        ...(p.visualRegion ? { visualRegion: p.visualRegion } : {}),
      };
    });
}

export async function retrieveCaseSources(args: {
  scope: CaseSelection;
  question: string;
  read: Reader;
  readForQuery?: (
    projectId: string,
    fileId: string,
    terms: string[],
    exact?: string[],
    page?: number
  ) => ReturnType<Reader>;
  list?: (
    projectId: string
  ) => Promise<
    { ok: true; value: DiscoveryFile[] } | { ok: false; error: string }
  >;
  deferIncomplete?: true;
  fileOverview?: boolean;
  caseReview?: true;
  /** Overrides the packet size; otherwise broad questions get more. */
  excerptLimit?: number;
  isActive: () => boolean;
  activity: (text: string) => void;
  coverage?: (coverage: Omit<SourceCoverage, 'representedFiles'>) => void;
}) {
  const { scope, question, read, isActive, activity } = args;
  const broad = !args.caseReview && wantsBroadCaseAnswer(question);
  const excerptLimit = Math.max(
    1,
    Math.min(
      BROAD_EXCERPTS,
      args.excerptLimit ?? (broad ? BROAD_EXCERPTS : MAX_EXCERPTS)
    )
  );
  const candidateLimit = excerptLimit > MAX_EXCERPTS ? BROAD_CANDIDATES : 12;
  if (
    !scope.wholeCase &&
    (!scope.fileIds.length || scope.fileIds.length > MAX_FILES)
  )
    throw new RetrievalError(
      'Select between one and ' + MAX_FILES + ' case files for this message.'
    );
  const listing = scope.wholeCase
    ? await args.list?.(scope.projectId)
    : undefined;
  if (scope.wholeCase && !listing?.ok)
    throw new RetrievalError(
      'The active case library could not be read. Try again or open the Library.'
    );
  const files = new Map(
    (listing?.ok ? listing.value : [])
      .filter(file => file.projectId === scope.projectId)
      .map(file => [file.id, file])
  );
  // Resolve explicit page requests before prefetching. Never pick just
  // the first of two identically named exhibits, or widen a missed lookup.
  const quotedNames = [
    ...question.matchAll(/"([^"\r\n]+)"|“([^”\r\n]+)”/g),
  ].map(m => (m[1] ?? m[2]).trim());
  const unquoted = question.replace(/"[^"\r\n]+"|“[^”\r\n]+”/g, ' ');
  const pages = [
    ...unquoted.matchAll(/\b(?:page|pg\.?|p\.)\s*#?\s*(\d{1,6})\b/gi),
  ];
  const requestedPage =
    !args.caseReview &&
    quotedNames.length === 1 &&
    /\.pdf$/i.test(quotedNames[0]) &&
    pages.length === 1 &&
    !/\b(?:compare|versus|across|elsewhere|other (?:files|reports|pages)|in addition|through|next page|previous page|entire|whole (?:case|report))\b|\d\s*(?:[-–,]|and|to)\s*\d/i.test(
      unquoted.replace(/\b[\w]+(?:[-_/][\w]+)+(?:\.\d+)?\b/g, ' ')
    ) &&
    !/\b(?:page|pg\.?|p\.)\s*#?\s*\d+\s*[-–,]\s*\d+/i.test(unquoted)
      ? Number(pages[0][1])
      : undefined;
  const pageByName = new Map<string, number>();
  if (requestedPage)
    pageByName.set(quotedNames[0].toLowerCase(), requestedPage);
  // Pair page numbers with filenames in either order. Avoid interpreting
  // ranges or a broad mixed-media comparison as an exclusive page request.
  if (
    scope.wholeCase &&
    !args.caseReview &&
    quotedNames.length >= 2 &&
    pages.length === quotedNames.length &&
    quotedNames.every(name => /\.pdf$/i.test(name)) &&
    !/\b(?:elsewhere|other (?:files|reports|pages)|in addition|through|next page|previous page|entire|whole (?:case|report)|recording|audio|video)\b|\d\s*(?:[-–,]|and|to)\s*\d/i.test(
      unquoted
    )
  ) {
    const pairs = [
      ...question.matchAll(
        /\bpage\s+(\d{1,6})\s+(?:of|in)\s+["“]([^"”\n]+\.pdf)["”]|["“]([^"”\n]+\.pdf)["”],?\s+page\s+(\d{1,6})\b/gi
      ),
    ];
    for (const pair of pairs) {
      const page = Number(pair[1] ?? pair[4]);
      if (page) pageByName.set((pair[2] ?? pair[3]).trim().toLowerCase(), page);
    }
    if (pageByName.size !== quotedNames.length) pageByName.clear();
  }

  if (pageByName.size && scope.wholeCase) {
    const found = new Set<string>();
    for (const [id, file] of files) {
      const name = file.name.toLowerCase();
      if (!pageByName.has(name)) files.delete(id);
      else found.add(name);
    }

    if (found.size !== pageByName.size)
      throw new CaseSourceUnavailable(
        'A named PDF was not found in this project. Check its filename in Files.'
      );
  }
  const plan = exhibitPlan(question, files);
  const queryFileRestriction = fileMediaRestriction(question);
  const focusedFileIds =
    plan.focused.size || args.caseReview || pageByName.size
      ? plan.focused
      : focusedMediaFileIds(question, files.values(), words(question));
  let restricted = !!pageByName.size;
  if (scope.wholeCase && (focusedFileIds.size || queryFileRestriction)) {
    for (const [id, file] of files) {
      if (
        (focusedFileIds.size && !focusedFileIds.has(id)) ||
        (queryFileRestriction &&
          fileMediaKind(file.name) !== queryFileRestriction)
      ) {
        files.delete(id);
        restricted = true;
      }
    }
  }
  const ids = scope.wholeCase ? [...files.keys()] : [...new Set(scope.fileIds)];
  const filesWithPassages = new Set<string>();
  const pdfs = new Map<string, NonNullable<SourceCoverage['pdfs']>[number]>();
  type LimitedFile = NonNullable<SourceCoverage['limitedFiles']>[number];
  const limited = new Map<string, LimitedFile>();
  for (const file of files.values()) {
    if (
      file.pdfCoverage &&
      (file.pdfCoverage.state !== 'complete' ||
        file.pdfCoverage.gaps.length ||
        file.pdfCoverage.failedPages?.length)
    )
      pdfs.set(file.id, {
        fileId: file.id,
        name: file.name,
        coverage: file.pdfCoverage,
      });
  }
  type Loaded = {
    doc?: Document;
    failure?: LimitedFile['limitation'];
  };
  async function load(
    fileId: string,
    terms: string[],
    exact: string[]
  ): Promise<Loaded> {
    const targetPage =
      requestedPage ??
      pageByName.get(files.get(fileId)?.name.toLowerCase() ?? '');
    const result = await (args.readForQuery
      ? targetPage
        ? args.readForQuery(scope.projectId, fileId, terms, exact, targetPage)
        : exact.length
          ? args.readForQuery(scope.projectId, fileId, terms, exact)
          : args.readForQuery(scope.projectId, fileId, terms)
      : read(scope.projectId, fileId));
    if (
      !result.ok ||
      result.value.id !== fileId ||
      result.value.projectId !== scope.projectId
    ) {
      const file = files.get(fileId);
      if (file)
        return {
          failure: !result.ok
            ? (result.originalState ?? 'unreadable')
            : 'unreadable',
        };
      throw new CaseSourceUnavailable(
        !result.ok && result.originalState
          ? result.error
          : 'A selected case file is no longer available. Review the source selection and try again.'
      );
    }
    // A scoped read skips the library listing. Bind citations to the
    // original that supplied this text, even if a later read replaces it.
    const expectedHash = files.get(fileId)?.sha256;
    if (
      expectedHash &&
      result.value.sha256 &&
      expectedHash !== result.value.sha256
    )
      throw new CaseSourceUnavailable(
        'The selected original changed during the search. Please ask again.'
      );
    return { doc: result.value };
  }
  function noteLoaded(fileId: string, loaded: Loaded) {
    if (loaded.failure) {
      const file = files.get(fileId);
      if (file)
        limited.set(fileId, {
          id: fileId,
          name: file.name,
          limitation: loaded.failure,
        });
      return;
    }
    const doc = loaded.doc;
    if (!doc) return;
    const evidencePassages = hasEvidencePassages(doc);
    if (evidencePassages) filesWithPassages.add(fileId);
    const file = files.get(fileId);
    const status = doc.sourceStatus ?? file?.sourceStatus;
    const pdf = doc.pdfCoverage ?? file?.pdfCoverage;
    const preparation = recordingPreparation(doc);
    const completeText = pdf
      ? accountedPdf(pdf)
      : preparation?.total
        ? preparation.complete
        : file
          ? fullySearchable({
              ...file,
              sourceStatus: status,
              passageCount: doc.passages.length,
            })
          : fileKind(doc.name) === 'Image' && evidencePassages;
    if (file || status || doc.pdfCoverage) {
      const limitation =
        pdf?.state === 'indexing'
          ? 'processing'
          : preparation?.inspectionError
            ? 'unreadable'
            : preparation?.unprepared
              ? args.caseReview
                ? 'unprepared'
                : 'unexamined'
              : !evidencePassages
                ? 'no-text'
                : !completeText &&
                    (status === 'partial' || !!pdf) &&
                    (!preparation || !preparation.complete)
                  ? 'partial'
                  : undefined;
      if (limitation)
        limited.set(fileId, {
          id: fileId,
          name: doc.name,
          limitation,
          notes: doc.coverageNotes ?? file?.coverageNotes,
        });
      else limited.delete(fileId);
    }
    if (
      doc.pdfCoverage &&
      (doc.pdfCoverage.state !== 'complete' ||
        doc.pdfCoverage.gaps.length ||
        doc.pdfCoverage.failedPages?.length)
    )
      pdfs.set(fileId, { fileId, name: doc.name, coverage: doc.pdfCoverage });
    else pdfs.delete(fileId);
  }
  if (
    args.fileOverview &&
    !scope.wholeCase &&
    ids.length === 1 &&
    !args.caseReview &&
    !args.deferIncomplete
  ) {
    activity('Gathering saved excerpts…');
    const loaded = await load(ids[0], [], []);
    if (!isActive() || !loaded.doc) return [];
    noteLoaded(ids[0], loaded);
    const selected = overviewExcerpts(loaded.doc, files.get(ids[0]));
    args.coverage?.({
      searchedFiles: 1,
      filesWithPassages: filesWithPassages.size,
      pdfs: pdfs.size ? [...pdfs.values()] : undefined,
      limitedFiles: limited.size ? [...limited.values()] : undefined,
    });
    return selected;
  }
  type Match = {
    row: Candidate;
    score: number;
    secondary?: true;
    matchedTerms?: string[];
  };
  function compare(a: Match, b: Match) {
    return b.score - a.score || Number(!!a.secondary) - Number(!!b.secondary);
  }
  function best(matches: Match[], keep = 12) {
    return matches.sort(compare).slice(0, keep);
  }
  const review = scope.wholeCase && args.caseReview;
  const reviewScaffolding = new Set(
    'account accounts all any anything case complete compare conflicting conflict conflicts contradiction contradictions detail discrepancies discrepancy discovery everything evidence explain find fully give identify inconsistencies inconsistency matter overview record summarise summarize summary there through walk whole'.split(
      ' '
    )
  );
  let queryHadExact = false;
  const responseLeaders = new Map<
    number,
    { row: Candidate; priority: number; score: number }
  >();
  async function scan(query: string) {
    const topic = plan.reduced.replace(
      /(?<![\d:])(?:\d+:)?\d{1,3}:[0-5]\d(?:\.\d+)?(?!\d)/g,
      ' '
    );
    const requested = words(topic).filter(
      term => !review || !reviewScaffolding.has(term)
    );
    const response = responseWeight(query);
    // Apply the desktop limit after expansion. An oversized search is
    // rejected before the original is read, even for a one-file case.
    const terms = response
      ? [...new Set([...responseTerms, ...requested])].slice(
          0,
          caseQueryLimits.terms
        )
      : requested;
    const termWeights = queryTermWeights(query, terms);
    const target = documentTarget(query);
    const ruling = rulingTarget(query);
    const comparing = hasComparisonCue(query) && plan.references.size >= 2;
    const evidenceTerms = new Set(
      terms.filter(
        term =>
          !reviewScaffolding.has(term) &&
          !/^(?:give|one|two|short|each|per|point|open|agreement|bullet|keep|under|word|words|sources?|both|about|with|does|says|cross-examination|deep|just|that|part|plain|english|timestamp|files?|case|first|second|cite|brief|sentence|sentences)$/.test(
            term
          )
      )
    );
    const comparisonTerms = new Map<string, number>();
    const quoted = /"([^"\r\n]+)"|“([^”\r\n]+)”/g;
    const quotedExact = [...query.matchAll(quoted)].map(match =>
      (match[1] ?? match[2]).trim()
    );
    // Unquoted identifiers are strict lookup targets only in explicit lookup
    // questions or when they have enough compound structure that a near match
    // is materially different. In an existence/alternatives question (for
    // example whether a W-2, bank statement, or ledger exists), treating one
    // absent simple identifier as strict would hide responsive alternatives.
    const unquotedIdentifiers = (
      plan.reduced
        .replace(quoted, ' ')
        .match(
          /(?<![\p{L}\p{N}_/-])[\p{L}\p{N}]+(?:[./_-][\p{L}\p{N}]+)+(?![\p{L}\p{N}_/-])/gu
        ) ?? []
    ).filter(value => /\p{N}/u.test(value));
    const monthName =
      '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
    const monthDateIdentifier = new RegExp(
      '^(?:\\d{1,2}[./_-]' +
        monthName +
        '[./_-]\\d{2,4}|' +
        monthName +
        '[./_-]\\d{1,2}[./_-]\\d{2,4}|\\d{4}[./_-]' +
        monthName +
        '[./_-]\\d{1,2})$',
      'i'
    );
    const strongIdentifier = unquotedIdentifiers.some(
      value =>
        (value.match(/[./_-]/gu) ?? []).length >= 2 &&
        /[\p{L}]/u.test(value) &&
        /[\p{N}]/u.test(value) &&
        !monthDateIdentifier.test(value)
    );
    const referToTarget = query.match(
      /^\s*(?:what|which)\s+(?:does|is)\s+([^.\n?]{1,100}?)\s+refers?\s+to\b/i
    );
    const referToLookup =
      referToTarget !== null && !/\bor\b|,|\/|\band\b/i.test(referToTarget[1]);
    const targetBeforeLocation = query.split(
      /\b(?:in|inside|within|at|from)\b/i
    )[0];
    const alternativeMatch = targetBeforeLocation.match(
      /\s(?:or|and\/or)\s+(.+?)\s*[.?!\s]*$/i
    );
    const alternativeIsInstruction =
      alternativeMatch !== null &&
      (/^(?:whether|if|it|there|you|i|we|they|he|she|is|are|was|were|do|does|did)\b/i.test(
        alternativeMatch[1]
      ) ||
        /^(?:tell|show|say|report|indicate|let)(?:\s+me)?\s+(?:where|when|how|what|why|whether|if|it|there)\b/i.test(
          alternativeMatch[1]
        ) ||
        (/^(?:tell|show|say|report|indicate|let)\b/i.test(
          alternativeMatch[1]
        ) &&
          /\b(?:whether|if|missing|absent|not\s+found|exists?)\b/i.test(
            alternativeMatch[1]
          )));
    const disjunctiveTarget =
      alternativeMatch !== null && !alternativeIsInstruction;
    const lookupIntent =
      quotedExact.length > 0 ||
      (!disjunctiveTarget &&
        (strongIdentifier ||
          referToLookup ||
          /^\s*(?:find|locate|look up|show|what exact|which exact)\b/i.test(
            query
          )));
    const exact = [
      ...new Set([
        ...quotedExact,
        ...(lookupIntent && !pageByName.size ? unquotedIdentifiers : []),
      ]),
    ]
      .filter(term => term.length && term.length <= caseQueryLimits.termLength)
      .slice(0, caseQueryLimits.exact);
    if (exact.length) queryHadExact = true;
    const patterns = new Map(
      exact.map(term => [
        term,
        new RegExp(caseExactPatterns([term])[0].source, 'giu'),
      ])
    );
    let all: Match[] = [];
    // The best recording and photo passages, kept apart so a packet full of
    // report pages can still carry what a recording shows or says.
    let mediaPool: Match[] = [];
    let winners: Match[] = [];
    const reviewRanks: Match[][] = Array.from(
      { length: REVIEW_WINDOWS },
      () => []
    );
    const reviewRepresentatives: {
      passage: Match;
      words: string[];
      text: string;
    }[] = [];
    const exactWinners = new Map<RegExp, Match>();
    const exactContentTokens = new Set(
      exact.flatMap(term => lexicalTokens(term))
    );
    const termWinners = new Map<string, Match>();
    const termFrequency = new Map<string, number>();
    const fallbackTermWinners = new Map<string, Match>();
    const fallbackTermFrequency = new Map<string, number>();
    const filenamesMatched = new Set<string>();
    let deferredFilenameMatches: Match[] = [];
    let deferredWinners: Match[] = [];
    let deferredFiles = 0;
    // Exact terms naming any exhibit of the matter are references to those
    // exhibits. They must not filter the desktop scan, or a comparison naming
    // two exhibits would return no passages from either.
    const catalogNames = exact.length
      ? [...files.values()].map(file => file.name.toLowerCase())
      : [];
    const exactForScan = exact.filter(term => {
      const value = term.toLowerCase();
      return !catalogNames.some(
        name => value === name || value === name.replace(/\.[^.]+$/, '')
      );
    });
    const queryMediaCues = mediaCues(query);
    const queryTemporalCues = temporalCues(query);
    const timeLeaders = new Map<number, Match>();
    const visualTimes =
      queryTemporalCues.times.length > 0 &&
      queryMediaCues.visual &&
      !queryMediaCues.audio &&
      !exactForScan.length;
    const nearbyFrames =
      visualTimes &&
      /\b(?:around|near(?:by)?|before|after|earlier|later|next|previous|between|until|through|from .{1,30} to|surrounding)\b|\d\s*[-–]\s*\d+:/i.test(
        query
      );
    const neighborsByTime = new Map<
      string,
      { distance: number; match: Match }
    >();
    const speakerContext =
      /\b(?:who (?:said|spoke|asked|speaks|talked|responded|answered|reported|called|described|mentioned|announced|is speaking)|speakers?|talk first|speaking|initiat\w*|conversations?|interrupt\w*)\b/i.test(
        query
      );
    const wantsMediaContext =
      speakerContext ||
      /\b(?:why|because|reason|changed|compare|comparison|discrepanc\w*|timeline|sequence|before|after|leading up|lead-up)\b/i.test(
        query
      );
    let sequence = 0;
    // Keep just the nearest context for retained matches. Holding every
    // recording here previously pinned the entire matter until ranking ended.
    const context = new WeakMap<Candidate, Candidate[]>();
    // Search terms such as “times” and “locations” often hit only a
    // spreadsheet header. Keep the adjacent records separately citable.
    const logContext = new WeakMap<Candidate, Candidate[]>();
    const wantsLog =
      !review &&
      /\b(?:timeline|chronolog\w*|sequence|times|when|in order|trace)\b/i.test(
        query
      );
    if (comparing)
      ids.sort((a, b) => {
        const rank = (id: string) =>
          !plan.references.has(id)
            ? 2
            : isRecordingName(files.get(id)?.name ?? '')
              ? 1
              : 0;
        return rank(a) - rank(b);
      });
    let matchingFiles = 0;
    const preload = Math.min(4, ids.length);
    const pending = new Map<number, Promise<Loaded>>();
    const prefetch = (index: number) => {
      if (index >= ids.length || pending.has(index)) return;
      if (!isActive()) return;
      const loading = load(
        ids[index],
        review ? [] : terms,
        review ? [] : exactForScan
      );
      loading.catch(() => {});
      pending.set(index, loading);
    };
    for (let index = 0; index < preload; index++) prefetch(index);
    for (const [index, fileId] of ids.entries()) {
      if (!isActive()) break;
      activity(
        'Searching case file ' + (index + 1) + ' of ' + ids.length + '…'
      );
      const loading =
        pending.get(index) ??
        load(fileId, review ? [] : terms, review ? [] : exactForScan);
      pending.delete(index);
      const loaded = await loading;
      if (!isActive()) break;
      prefetch(index + preload);
      noteLoaded(fileId, loaded);
      const doc = loaded.doc;
      if (!doc || !isActive()) continue;
      const title = doc.name.toLowerCase();
      const verifyPage = pageByName.get(title);
      if (pageByName.size && !verifyPage) continue;
      if (
        queryFileRestriction &&
        fileMediaKind(doc.name) !== queryFileRestriction
      )
        continue;
      if (focusedFileIds.size && !focusedFileIds.has(fileId)) continue;
      const exactPatterns = (review ? [] : exact)
        .map(term => patterns.get(term))
        .filter(pattern => pattern !== undefined);
      const stem = title.replace(/\.[^.]+$/, '');
      const filenameCandidate =
        !review &&
        exact.some(term => {
          const value = term.toLowerCase();
          return value === title || value === stem;
        });
      if (filenameCandidate)
        for (const term of exact) {
          const value = term.toLowerCase();
          if (value === title || value === stem) filenamesMatched.add(term);
        }
      const named =
        plan.references.has(fileId) || (!review && namesExhibit(query, title));
      const titleTokens = new Set(title.match(/[\p{L}\p{N}]{2,}/gu) ?? []);
      const titleRelevance = named ? 0 : filenameScore(titleTokens, terms);
      const titleScore = named ? 100 : 0;
      let local: Match[] = [];
      let deferred: Match[] = [];
      const reviewWindows = new Map<number, Match>();
      let passages = contentPassages(doc.passages);
      if (visualTimes && !nearbyFrames && recordingKind(doc.name) === 'video') {
        // Precise frame lookups must not mix in a later scene change
        // sharing the same displayed second, or a neighboring transcript.
        const requested = new Set(
          queryTemporalCues.times.map(time => time.exact)
        );
        const matches = passages.filter(passage => {
          if (mediaPassageKind(passage) !== 'visual') return false;
          const interval = locatorInterval(passage.locator);
          return interval && requested.has(interval.start);
        });
        if (matches.length) {
          const missing = new Set(requested);
          for (const hit of matches)
            missing.delete(locatorInterval(hit.locator)?.start ?? -1);
          // Keep a subsecond sample only if this requested instant has no exact frame.
          if (missing.size)
            for (const passage of passages) {
              const start = locatorInterval(passage.locator)?.start;
              if (
                start !== undefined &&
                mediaPassageKind(passage) === 'visual' &&
                missing.has(Math.floor(start)) &&
                queryTemporalCues.times.some(
                  t => t.wholeSecond && t.exact === Math.floor(start)
                )
              )
                matches.push(passage);
            }
          passages = matches;
        }
      }
      const boilerplate = documentBoilerplate(
        scope.projectId,
        fileId,
        passages
      );
      const recording = isRecordingName(doc.name);
      const suggestions = new Map<string, string>();
      const names = recording
        ? counselSpeakers(
            scope.projectId,
            fileId,
            files.get(fileId)?.sha256 ?? doc.sha256,
            passages,
            suggestions
          )
        : undefined;
      const compareRecording =
        comparing && named && recording && comparisonTerms.size > 0;
      for (const [passageIndex, passage] of passages.entries()) {
        if (
          verifyPage &&
          Number(
            /^(?:(?:OCR|AI)\s+)?Page\s+(\d+)\b/i.exec(passage.locator)?.[1]
          ) !== verifyPage
        )
          continue;
        const unconfirmedSpeech = isUnconfirmedSpeech(passage);
        const passageId = 'P' + ++sequence + ':';
        const range = mediaPassageKind(passage)
          ? { start: 0, end: passage.text.length }
          : contentRange(passage.text, boilerplate);
        const exactMatches: (Match & { hits: Occurrence[] })[] = [];
        const exactParts = exactPatterns.length
          ? [...exactChunks(passage.text, exactPatterns, passage.exactHit)]
          : [];
        const filenameFallback =
          exactPatterns.length > 0 && !exactParts.length && filenameCandidate;
        const parts = exactPatterns.length
          ? exactParts.length
            ? exactParts
            : filenameFallback
              ? chunks(passage.text, range.start, range.end)
              : []
          : chunks(passage.text, range.start, range.end);
        for (const part of parts) {
          const tokens =
            terms.length || compareRecording
              ? new Set(lexicalTokens(scoringText(part.text, boilerplate)))
              : undefined;
          const label = names?.get(passage.locator);
          if (label && tokens)
            for (const token of lexicalTokens(label)) tokens.add(token);
          const matched = terms.filter(term => tokens?.has(term));
          const locationScore = review
            ? 0
            : target(passage.locator, part.text) +
              (ruling?.(title, part.text) ?? 0);
          const mediaRelevance = mediaScore(
            queryMediaCues,
            passage,
            named,
            queryTemporalCues
          );
          const responseScore = response?.(part.text) ?? 0;
          if (
            !review &&
            !part.hits &&
            !matched.length &&
            !responseScore &&
            !named &&
            !locationScore &&
            mediaRelevance <= 0
          )
            continue;

          const contentMatched = matched.filter(
            term => !named || !titleTokens.has(term)
          );
          // When comparing reports to recordings, speakers often omit
          // names stated in the report. Boost distinctive repeated words
          // from the relevant document sections, without treating them as
          // literal search hits or replacing timestamp and quote matches.
          let shared = 0;
          if (compareRecording && tokens) {
            for (const token of tokens)
              shared += comparisonTerms.get(token) ?? 0;
            shared /= Math.max(1, Math.sqrt(tokens.size / 32));
          }
          const score =
            titleScore +
            responseScore +
            Math.min(shared, 10) * 4 +
            (comparing && named
              ? contentMatched.reduce(
                  (n, term) =>
                    n +
                    (evidenceTerms.has(term) ? (term.length >= 6 ? 6 : 2) : -2),
                  0
                )
              : 0) +
            locationScore +
            mediaRelevance +
            spellingAnswerScore(query, part.text) +
            contentMatched.reduce(
              (total, term) => total + (termWeights.get(term) ?? 1),
              0
            ) *
              2 +
            titleRelevance;
          const timed =
            queryTemporalCues.times.length > 1 || nearbyFrames
              ? locatorInterval(passage.locator)
              : undefined;
          // Count every occurrence before pruning. A rare hit on a later
          // page or turn must still be able to win its own search term.
          const frequencyTarget = filenameFallback
            ? fallbackTermFrequency
            : termFrequency;
          const winnerTarget = filenameFallback
            ? fallbackTermWinners
            : termWinners;
          if (!review)
            for (const term of matched)
              frequencyTarget.set(term, (frequencyTarget.get(term) ?? 0) + 1);
          if (
            !review &&
            !timed &&
            !responseScore &&
            !exactPatterns.length &&
            local.length >= 12 &&
            score <= local[local.length - 1].score &&
            !matched.some(
              term =>
                !exactContentTokens.has(term) &&
                score > (winnerTarget.get(term)?.score ?? -1)
            )
          )
            continue;
          const match: Match = {
            score,
            row: {
              id: passageId + part.offset,
              sourceId: fileId,
              sourceName: doc.name,
              projectId: scope.projectId,
              locator:
                (part.hits
                  ? part.text.length < passage.text.length
                  : part.offset > range.start ||
                    part.offset + part.text.length < range.end) &&
                !passage.exactHit
                  ? passage.locator +
                    ', characters ' +
                    (part.offset + 1) +
                    '–' +
                    (part.offset + part.text.length)
                  : passage.locator,
              text: part.text,
              ...citationOrigin(passage, doc.sha256 ? doc : files.get(fileId)),
              ...(suggestions.has(passage.locator) && {
                suggestedVoice: suggestions.get(passage.locator),
              }),
              ...(names?.has(passage.locator) && {
                counselSpeaker: names.get(passage.locator),
              }),
              ...(passage.visualRegion
                ? { visualRegion: passage.visualRegion }
                : {}),
              ...(unconfirmedSpeech && { unconfirmedSpeech: true }),
              ...(filenameFallback && !part.hits && { filenameMatch: true }),
            },
            matchedTerms: matched,
          };
          if (responseScore && !review && !exactPatterns.length) {
            for (const [stage, priority] of responseStages(query, match.row)) {
              const prior = responseLeaders.get(stage);
              if (
                !prior ||
                priority > prior.priority ||
                (priority === prior.priority && score > prior.score)
              ) {
                responseLeaders.set(stage, {
                  priority,
                  score,
                  row: {
                    ...match.row,
                    text: match.row.text.split('').join(''),
                  },
                });
              }
            }
          }
          if (wantsLog && !part.hits && passage.locator.startsWith('Sheet ')) {
            const sheet = /^(Sheet ".+", row )1$/.exec(passage.locator)?.[1];
            const column = sheet
              ? passage.text
                  .split('\t')
                  .findIndex(cell => /\b(?:time|date|timestamp)\b/i.test(cell))
              : -1;
            if (sheet && column >= 0) {
              const rows: Candidate[] = [];
              for (const p of passages.slice(
                passageIndex + 1,
                passageIndex + 5
              )) {
                if (!p.locator.startsWith(sheet)) break;
                if (!/\d/.test(p.text.split('\t')[column] ?? '')) continue;
                rows.push({
                  id: 'log-' + ++sequence,
                  sourceId: fileId,
                  sourceName: doc.name,
                  projectId: scope.projectId,
                  locator: p.locator,
                  text: p.text.slice(0, EXCERPT_LENGTH),
                  ...citationOrigin(p, doc.sha256 ? doc : files.get(fileId)),
                });
              }
              if (rows.length) logContext.set(match.row, rows);
            }
          }
          if (!review && timed && !part.hits) {
            for (const time of queryTemporalCues.times) {
              if (
                nearbyFrames &&
                timed.start !== time.exact &&
                mediaPassageKind(passage) === 'visual'
              ) {
                const distance = Math.abs(timed.start - time.exact);
                const key = time.exact + (timed.start < time.exact ? '-' : '+');
                const prior = neighborsByTime.get(key);
                if (
                  distance <= 25 &&
                  (!prior ||
                    distance < prior.distance ||
                    (distance === prior.distance &&
                      match.score > prior.match.score))
                )
                  neighborsByTime.set(key, {
                    distance,
                    match: {
                      ...match,
                      row: {
                        ...match.row,
                        text: match.row.text.split('').join(''),
                      },
                    },
                  });
              }
              if (!scoreAt(time, timed)) continue;
              if (match.score > (timeLeaders.get(time.exact)?.score ?? -1)) {
                timeLeaders.set(time.exact, {
                  ...match,
                  row: {
                    ...match.row,
                    text: match.row.text.split('').join(''),
                  },
                });
              }
            }
          }
          if (!review && matched.length) {
            for (const term of matched) {
              if (
                !exactContentTokens.has(term) &&
                match.score > (winnerTarget.get(term)?.score ?? -1)
              )
                winnerTarget.set(term, match);
            }
          }
          if (review) {
            const position =
              (passageIndex + part.offset / passage.text.length) /
              passages.length;
            const bucket = Math.floor(position * REVIEW_WINDOWS);
            const previous = reviewWindows.get(bucket);
            if (
              !previous ||
              score > previous.score ||
              (score === previous.score && bucket === REVIEW_WINDOWS - 1)
            )
              reviewWindows.set(bucket, match);
          } else if (part.hits)
            exactMatches.push({ ...match, hits: part.hits });
          else if (filenameFallback) deferred = best([...deferred, match]);
          else local = best([...local, match]);
        }
        if (exactMatches.length) {
          const covered = new Set<Occurrence>();
          const excerpts = new Map<string, Set<RegExp>>();
          const passageMatches: Match[] = [];
          exactMatches.sort(
            (a, b) => compare(a, b) || b.hits.length - a.hits.length
          );
          for (const { hits, ...match } of exactMatches) {
            const represented =
              excerpts.get(match.row.text) ?? new Set<RegExp>();
            const hit = hits.find(
              hit => !represented.has(hit.pattern) && !covered.has(hit)
            );
            if (!hit) continue;
            if (doc.textLocations && !passage.exactHit)
              match.row.locator =
                exactTextLocator(passage.locator, passage.text, hit) ??
                match.row.locator;
            excerpts.set(match.row.text, represented);
            if (passageMatches.length < 12) passageMatches.push(match);
            for (const hit of hits) {
              covered.add(hit);
              const { pattern } = hit;
              represented.add(pattern);
              if (match.score > (exactWinners.get(pattern)?.score ?? -1))
                exactWinners.set(pattern, {
                  ...match,
                  row: {
                    ...match.row,
                    text: match.row.text.split('').join(''),
                  },
                });
            }
          }
          for (const extra of passageMatches.slice(1)) extra.secondary = true;
          local = best([...local, ...passageMatches]);
        }
      }
      if (comparing && named && !recording && comparisonTerms.size < 128) {
        const counts = new Map<string, number>();
        for (const match of best(
          [...local, ...deferred, ...reviewWindows.values()],
          6
        )) {
          for (const token of match.row.text
            .toLowerCase()
            .match(/\p{L}{6,}/gu) ?? []) {
            if (
              token.length > 64 ||
              stopWords.has(token) ||
              genericFilenameTerms.has(token) ||
              titleTokens.has(token) ||
              /^(?:machine|observation|transcription|original|verify|against|recorded|office|record|county|defendant)$/.test(
                token
              )
            )
              continue;
            counts.set(token, (counts.get(token) ?? 0) + 1);
          }
        }
        for (const [word, count] of counts)
          if (count >= 2 && comparisonTerms.size < 128)
            comparisonTerms.set(word, Math.min(count, 8));
      }
      if (!review && wantsMediaContext && recording) {
        const leaders = best(
          [...local, ...deferred].filter(
            m =>
              (m.matchedTerms?.length ?? 0) >= 3 ||
              (speakerContext && mediaPassageKind(m.row) === 'audio')
          ),
          candidateLimit
        );
        // A rare term can win the final packet without making the local
        // score cut. Preserve its context while this recording is open.
        for (const winner of [
          ...termWinners.values(),
          ...fallbackTermWinners.values(),
        ]) {
          if (
            winner.row.sourceId === fileId &&
            !leaders.includes(winner) &&
            (speakerContext || (winner.matchedTerms?.length ?? 0) >= 3)
          )
            leaders.push(winner);
        }
        if (leaders.length) {
          const ordered = passages
            .flatMap(passage => {
              const interval = locatorInterval(passage.locator);
              return interval ? [{ passage, start: interval.start }] : [];
            })
            .sort((a, b) => a.start - b.start);
          for (const match of leaders) {
            const hit = match.row;
            const center = locatorInterval(hit.locator);
            if (!center) continue;
            const kind = mediaPassageKind(hit);
            const neighbors: Candidate[] = [];
            // For a voice question include one independently citable frame
            // inside the utterance. A face in a neighboring scene proves nothing.
            const pair = speakerContext && kind === 'audio' && !visualTimes;
            let lo = 0,
              hi = ordered.length;
            const from = pair ? center.start : center.end - 0.001;
            while (lo < hi) {
              const mid = (lo + hi) >>> 1;
              if (ordered[mid].start < from) lo = mid + 1;
              else hi = mid;
            }
            const appendNeighbor = (passage: (typeof passages)[number]) => {
              neighbors.push({
                id: 'C' + ++sequence,
                sourceId: fileId,
                sourceName: doc.name,
                projectId: scope.projectId,
                locator: passage.locator,
                text: passage.text.slice(0, EXCERPT_LENGTH).split('').join(''),
                ...citationOrigin(
                  passage,
                  doc.sha256 ? doc : files.get(fileId)
                ),
                ...(suggestions.has(passage.locator) && {
                  suggestedVoice: suggestions.get(passage.locator),
                }),
                ...(names?.has(passage.locator) && {
                  counselSpeaker: names.get(passage.locator),
                }),
                ...(passage.visualRegion
                  ? { visualRegion: passage.visualRegion }
                  : {}),
                ...(isUnconfirmedSpeech(passage) && {
                  unconfirmedSpeech: true,
                }),
              });
            };
            // An introduction often occupies its own short segment.
            // Include it as a separate source, never infer identity from
            // the speaker number or carry context across a channel.
            if (pair) {
              const channel = /recording index, track (\d+)$/.exec(
                hit.locator
              )?.[1];
              for (let j = lo - 1; channel && j >= 0; j--) {
                const { passage, start } = ordered[j];
                if (center.start - start > 12) break;
                if (
                  !passage.locator.endsWith(
                    'recording index, track ' + channel
                  ) ||
                  mediaPassageKind(passage) !== 'audio'
                )
                  continue;
                const before = locatorInterval(passage.locator);
                if (
                  before &&
                  before.end <= center.start &&
                  center.start - before.end <= 1.5
                )
                  appendNeighbor(passage);
                break;
              }
            }
            let frame = false,
              replies = 0;
            for (let i = lo; i < ordered.length; i++) {
              const { passage, start } = ordered[i];
              if (start > center.end + 25 || replies >= 2) break;
              const other = mediaPassageKind(passage);
              if (pair && !frame && other === 'visual' && start < center.end)
                frame = true;
              else if (
                start >= center.end - 0.001 &&
                other === kind &&
                passage.locator !== hit.locator
              )
                replies++;
              else continue;
              appendNeighbor(passage);
            }
            context.set(hit, neighbors);
          }
        }
      }
      if (review) {
        const seen = new Set<string>();
        let rank = 0;
        for (const match of [...reviewWindows.values()].sort(compare)) {
          const key = match.row.text.replace(/\s+/g, ' ').trim().toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          match.row.text = match.row.text.split('').join('');
          if (rank === 0 && ids.length > MAX_REVIEW_EXCERPTS) {
            // Compact long runs to the best related pairs before continuing.
            // The ordinary score leaders still compete across every document.
            if (reviewRepresentatives.length >= 4096) {
              const retained = new Set(
                relatedCasePassages(reviewRepresentatives)
              );
              const kept = reviewRepresentatives.filter(entry =>
                retained.has(entry.passage)
              );
              reviewRepresentatives.length = 0;
              reviewRepresentatives.push(...kept);
            }
            reviewRepresentatives.push({
              passage: match,
              words: words(key).filter(word => !reviewScaffolding.has(word)),
              text: key,
            });
          }
          const round = reviewRanks[rank++];
          round.push(match);
          round.sort(compare);
          if (round.length > MAX_REVIEW_EXCERPTS) round.pop();
        }
        continue;
      }
      if (named && local[0]?.score > titleScore)
        local = local.filter(match => match.score > titleScore);
      // Detach retained substrings from potentially multi-megabyte page strings.
      // Only the current document and score leaders survive.
      for (const match of local)
        match.row.text = match.row.text.split('').join('');
      if (local[0]) {
        matchingFiles++;
        winners = best([...winners, local[0]], candidateLimit);
      }
      all = best([...all, ...local], candidateLimit);
      mediaPool = best(
        [...mediaPool, ...local.filter(match => mediaPassageKind(match.row))],
        MEDIA_FLOOR
      );
      if (named && deferred[0]?.score > titleScore)
        deferred = deferred.filter(match => match.score > titleScore);
      if (deferred.length) {
        for (const match of deferred)
          match.row.text = match.row.text.split('').join('');
        if (!local.length) deferredFiles++;
        deferredWinners = best(
          [...deferredWinners, deferred[0]],
          candidateLimit
        );
        deferredFilenameMatches = best(
          [...deferredFilenameMatches, ...deferred],
          candidateLimit
        );
      }
    }
    // Filename-match fallback applies only when no exact term is a content
    // target: every exact term named an exhibit of this matter. Otherwise the
    // exact terms are strict content targets and absent content means no hit.
    const strictContent = exact.some(term => !filenamesMatched.has(term));
    if (!strictContent) {
      for (const [term, count] of fallbackTermFrequency)
        termFrequency.set(term, (termFrequency.get(term) ?? 0) + count);
      for (const [term, match] of fallbackTermWinners)
        if (match.score > (termWinners.get(term)?.score ?? -1))
          termWinners.set(term, match);
      matchingFiles += deferredFiles;
      winners = best([...winners, ...deferredWinners], candidateLimit);
      all = best([...all, ...deferredFilenameMatches], candidateLimit);
    }
    if (review)
      return {
        hits: [
          ...new Map(
            [
              ...(ids.length > MAX_REVIEW_EXCERPTS
                ? relatedCasePassages(reviewRepresentatives)
                : []),
              ...reviewRanks.flat(),
            ].map(({ row }) => [row.id, row])
          ).values(),
        ].slice(0, MAX_REVIEW_EXCERPTS),
        matchingFiles: undefined,
      };
    // Comparative and detail questions often require several facets that no
    // single passage contains (for example an earlier civil account and a
    // later rage/strangulation account). Preserve the strongest passage for
    // the least-common matched query terms before filling the packet by
    // overall score, instead of letting repeated case names crowd them out.
    const exactLeaderTexts = new Set(
      [...exactWinners.values()].map(match =>
        match.row.text.replace(/\s+/g, ' ').trim().toLowerCase()
      )
    );
    const termLeaders = [...termWinners.entries()]
      .sort(
        (a, b) =>
          (termFrequency.get(a[0]) ?? 0) - (termFrequency.get(b[0]) ?? 0) ||
          (termWeights.get(b[0]) ?? 1) - (termWeights.get(a[0]) ?? 1) ||
          b[0].length - a[0].length ||
          b[1].score - a[1].score ||
          a[0].localeCompare(b[0])
      )
      .map(([, match]) => match)
      .filter(
        match =>
          !exactLeaderTexts.has(
            match.row.text.replace(/\s+/g, ' ').trim().toLowerCase()
          )
      )
      .slice(0, 6);
    const comparisonRows = comparing
      ? diversify(
          all.map(match => ({
            ...match,
            sourceId: match.row.sourceId,
            sourceName: match.row.sourceName,
          })),
          8
        )
      : [];
    const orderedMatches = [
      ...(plan.references.size
        ? winners.filter(match => plan.references.has(match.row.sourceId))
        : []),
      ...queryTemporalCues.times.flatMap(time => {
        const match = timeLeaders.get(time.exact);
        return match && (!strictContent || !match.row.filenameMatch)
          ? [match]
          : [];
      }),
      ...[...neighborsByTime.values()]
        .map(item => item.match)
        .filter(match => !strictContent || !match.row.filenameMatch),
      ...(queryTemporalCues.exact !== undefined
        ? all.filter(
            match => temporalScore(queryTemporalCues, match.row) >= 100
          )
        : []),
      ...comparisonRows,
      ...(ruling
        ? all
            .filter(match => match.row.sourceId === all[0].row.sourceId)
            .slice(0, 4)
        : []),
      ...best([...exactWinners.values()]),
      ...(queryFileRestriction || focusedFileIds.size === 1
        ? []
        : best(winners, candidateLimit).slice(0, 6)),
      ...termLeaders,
      ...all,
      ...best(winners, candidateLimit),
    ];
    const hitTerms = new Map(
      orderedMatches.map(match => [match.row.id, match.matchedTerms ?? []])
    );
    const hits = [
      ...new Map(orderedMatches.map(m => [m.row.id, m.row])).values(),
    ];
    if (wantsLog && !strictContent) {
      // Preserve the highest ranked matches from other exhibits. Share
      // the existing packet budget, even if many sheets matched.
      const lead = hits.slice(0, Math.min(5, Math.ceil(excerptLimit / 2)));
      const nearby = lead.flatMap(hit => logContext.get(hit) ?? []);
      if (nearby.length) {
        const used = new Set(
          lead.map(hit => JSON.stringify([hit.sourceId, hit.locator]))
        );
        const rest = [...nearby.slice(0, 4), ...hits.slice(lead.length)].filter(
          hit => {
            if (!hit.locator.startsWith('Sheet ')) return true;
            const key = JSON.stringify([hit.sourceId, hit.locator]);
            if (used.has(key)) return false;
            used.add(key);
            return true;
          }
        );
        hits.splice(lead.length, hits.length, ...rest);
      }
    }
    const withMediaPool = (list: typeof hits) => {
      const kept = new Set(list.map(hit => hit.id));
      return [
        ...list,
        ...mediaPool.map(match => match.row).filter(row => !kept.has(row.id)),
      ];
    };
    if (!review && wantsMediaContext) {
      // Keep causal media evidence contiguous. The setup question and the
      // answer often fall into separate short recording passages, so append
      // the next same-kind observations immediately after a selected hit
      // before the packet cap is applied.
      const rarityOf = (hit: (typeof hits)[number], index: number) => {
        const matched = [...new Set(hitTerms.get(hit.id) ?? [])];
        return {
          hit,
          index,
          termCount: matched.length,
          rarity: matched.reduce(
            (score, term) => score + 1 / ((termFrequency.get(term) ?? 0) + 1),
            0
          ),
        };
      };
      if (queryFileRestriction && queryTemporalCues.exact === undefined) {
        const originalOrder = new Map(
          hits.map((hit, index) => [hit.id, index])
        );
        hits.sort(
          (a, b) =>
            rarityOf(b, 0).rarity - rarityOf(a, 0).rarity ||
            (originalOrder.get(a.id) ?? 0) - (originalOrder.get(b.id) ?? 0)
        );
      }
      const contextualized: typeof hits = [];
      const key = (hit: Candidate) => hit.sourceId + '\0' + hit.locator;
      const usedLocators = new Set(hits.map(key));
      const centerIds = new Set(
        hits
          .map((hit, index) => ({ id: hit.id, ...rarityOf(hit, index) }))
          .filter(
            hit =>
              hit.termCount >= 3 ||
              (speakerContext && mediaPassageKind(hit.hit) === 'audio')
          )
          .sort(
            (a, b) =>
              b.rarity - a.rarity ||
              b.termCount - a.termCount ||
              a.index - b.index
          )
          .slice(0, 4)
          .map(hit => hit.id)
      );
      for (const hit of hits) {
        contextualized.push(hit);
        if (!centerIds.has(hit.id)) continue;
        for (const neighbor of context.get(hit) ?? []) {
          if (usedLocators.has(key(neighbor))) continue;
          usedLocators.add(key(neighbor));
          contextualized.push(neighbor);
        }
      }
      return {
        hits: withMediaPool(contextualized.slice(0, candidateLimit)),
        matchingFiles,
      };
    }
    return {
      hits: withMediaPool(hits.slice(0, candidateLimit)),
      matchingFiles,
    };
  }
  const scanned = await scan(question);
  const { matchingFiles } = scanned;
  let hits = scanned.hits;
  if (!isActive()) return [];
  // Hold back part of a broad packet for files and kinds of evidence that no
  // keyword reached, such as recordings described in different words.
  const reserved =
    broad &&
    !review &&
    scope.wholeCase &&
    !restricted &&
    excerptLimit > MAX_EXCERPTS
      ? Math.floor(excerptLimit / 4)
      : 0;
  const ranked = hits;
  if (
    excerptLimit > MAX_EXCERPTS &&
    !review &&
    temporalCues(question).exact === undefined
  )
    hits = diversify(ranked, excerptLimit - reserved);
  // Keyword matching can miss a file entirely when it describes the same fact
  // with different words. While packet capacity is unused, top up with spread
  // coverage samples from otherwise unrepresented files, honestly labeled so
  // the model does not treat them as keyword matches.
  if (
    !review &&
    scope.wholeCase &&
    !queryHadExact &&
    hits.length < excerptLimit &&
    args.readForQuery
  ) {
    const representedIds = new Set(hits.map(hit => hit.sourceId));
    const missing = ids.filter(id => {
      return (
        !representedIds.has(id) && filesWithPassages.has(id) && !limited.has(id)
      );
    });
    if (broad) {
      // Recordings and photos first, rotating kinds, then documents.
      const rotation = (id: string) =>
        kindOrder.indexOf(fileMediaKind(files.get(id)?.name ?? '')) || 4;
      const seen = new Map<number, number>();
      const position = new Map(
        missing.map(id => {
          const kind = rotation(id);
          const index = seen.get(kind) ?? 0;
          seen.set(kind, index + 1);
          return [id, index * 10 + kind];
        })
      );
      missing.sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0));
    }
    let budget = excerptLimit - hits.length;
    const share = Math.max(1, Math.ceil(budget / Math.max(1, missing.length)));
    for (const [order, fileId] of missing.entries()) {
      if (budget <= 0 || !isActive()) break;
      activity(
        'Sampling unrepresented case file ' +
          (order + 1) +
          ' of ' +
          missing.length +
          '…'
      );
      const loaded = await load(fileId, [], []);
      const doc = loaded.doc;
      if (!doc) continue;
      let taken = 0;
      const filePassages = contentPassages(doc.passages);
      const boilerplate = documentBoilerplate(
        scope.projectId,
        fileId,
        filePassages
      );
      // A broad question samples across the whole file, not only its start.
      const step =
        broad && filePassages.length > share ? filePassages.length / share : 1;
      const sampled =
        step > 1
          ? Array.from(
              { length: share },
              (_, index) => filePassages[Math.floor(index * step)]
            )
          : filePassages;
      for (const passage of sampled) {
        if (taken >= share || budget <= 0) break;
        const range = mediaPassageKind(passage)
          ? { start: 0, end: passage.text.length }
          : contentRange(passage.text, boilerplate);
        const text = passage.text
          .slice(range.start, Math.min(range.end, range.start + EXCERPT_LENGTH))
          .split('')
          .join('');
        if (!text.trim()) continue;
        hits.push({
          id: 'coverage-' + fileId + ':' + taken,
          sourceId: fileId,
          sourceName: doc.name,
          projectId: scope.projectId,
          locator: passage.locator,
          text,
          ...citationOrigin(passage, doc.sha256 ? doc : files.get(fileId)),
          ...(passage.visualRegion
            ? { visualRegion: passage.visualRegion }
            : {}),
          ...(isUnconfirmedSpeech(passage) && { unconfirmedSpeech: true }),
          coverageSample: true,
        });
        taken++;
        budget--;
      }
    }
  }
  if (reserved && hits.length < excerptLimit) {
    const chosen = new Set(hits.map(hit => hit.id));
    hits = [
      ...hits,
      ...diversify(
        ranked.filter(hit => !chosen.has(hit.id)),
        excerptLimit - hits.length
      ),
    ];
  }
  args.coverage?.({
    searchedFiles: ids.length,
    filesWithPassages: filesWithPassages.size,
    ...(review ? { caseReview: true } : { matchingFiles }),
    pdfs: pdfs.size ? [...pdfs.values()] : undefined,
    limitedFiles: limited.size ? [...limited.values()] : undefined,
    ...(scope.wholeCase && !restricted
      ? {
          wholeCase: true,
          project: projectSourceCounts([...files.values()]),
        }
      : {}),
  });
  if (args.deferIncomplete && pdfs.size)
    throw new NoMatchingPassages(
      'Some selected PDF pages are not searchable.',
      true
    );
  if (args.deferIncomplete && !hits.length)
    throw new NoMatchingPassages('No matching passages.', limited.size > 0);
  if (responseLeaders.size) {
    const leaders = [0, 1, 2].flatMap(
      stage => responseLeaders.get(stage)?.row ?? []
    );
    hits = [
      ...new Map([...leaders, ...hits].map(row => [row.id, row])).values(),
    ];
  }
  return (review ? hits : withMediaFloor(hits, excerptLimit, question)).map(
    ({ id: _id, ...source }) => source
  );
}

/** Matching recording or photo passages kept in a packet, when there are any. */
const MEDIA_FLOOR = 3;
/**
 * Written reports match a question's words more often than the short
 * transcript and frame passages of a recording do, so a plain top-N packet
 * can leave out what a video shows or a recording says. Keep a few of the
 * best matching recording and photo passages in the packet, in place of the
 * lowest ranked document passages.
 */
function withMediaFloor<
  T extends { locator: string; text: string; coverageSample?: boolean },
>(hits: T[], limit: number, question: string) {
  const top = hits.slice(0, limit);
  if (hits.length <= limit || fileMediaRestriction(question)) return top;
  const isMedia = (hit: T) => !!mediaPassageKind(hit);
  const present = top.filter(isMedia).length;
  if (present >= MEDIA_FLOOR) return top;
  const extra = hits
    .slice(limit)
    .filter(hit => isMedia(hit) && !hit.coverageSample)
    .slice(0, MEDIA_FLOOR - present);
  if (!extra.length) return top;
  const result = [...top];
  let replace = extra.length;
  for (let index = result.length - 1; index >= 0 && replace > 0; index--)
    if (!isMedia(result[index]) && !result[index].coverageSample) {
      result.splice(index, 1);
      replace--;
    }
  return [...result, ...extra].slice(0, limit);
}

// Preserve the original S labels, including gaps. Give each cited exhibit
// a turn before adding a second passage from any exhibit. Never truncate
// a reading in the middle of a qualification or a quotation. For a
// completeness repair omit the answer to include skipped exhibits too.
export function comparisonPacket(
  sources: CaseCitation[],
  answer?: string,
  budget = 28000
) {
  const packet = casePassagePacket(sources);
  const refs = new Set(
    [...(answer ?? '').matchAll(/\[[SR]\d+\b[^\]\r\n]{0,240}\]/g)].flatMap(
      group => [...group[0].matchAll(/\bS[1-9]\d*\b/g)].map(m => m[0])
    )
  );
  const byFile = new Map<string, typeof packet>();
  for (const [index, item] of packet.entries()) {
    if (answer !== undefined && !refs.has(item.ref)) continue;
    const id = sources[index].sourceId;
    const items = byFile.get(id) ?? [];
    items.push(item);
    byFile.set(id, items);
  }
  if (answer !== undefined && byFile.size < 2) return packet;
  const selected: typeof packet = [];
  for (let round = 0; round < packet.length; round++) {
    for (const items of byFile.values()) {
      const item = items[round];
      if (!item) continue;
      const size = JSON.stringify(item).length + 1;
      if (size > budget) {
        if (!round && answer !== undefined) return [];
        continue;
      }
      selected.push(item);
      budget -= size;
    }
  }
  return selected;
}
