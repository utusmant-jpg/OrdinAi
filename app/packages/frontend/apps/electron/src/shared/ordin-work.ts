/**
 * Work products: files Ordin makes for counsel in a matter (Word, PowerPoint,
 * Excel, PDF and pictures), kept with the matter and shown beside the chat.
 */

// A stand-alone chat has its own work folder. Encoding the complete thread
// identifier keeps IDs distinct even on case-insensitive Windows volumes.
export function standaloneWorkId(threadId: string) {
  const bytes = new TextEncoder().encode(threadId);
  if (!threadId || bytes.length > 54)
    throw new Error('This chat has an invalid work identifier.');
  return (
    'standalone-' +
    Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  );
}
export function isStandaloneWorkId(id: string) {
  return /^standalone-(?:[a-f0-9]{2}){1,54}$/.test(id);
}

export const WORK_KINDS = ['docx', 'pptx', 'xlsx', 'pdf', 'png'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];
export function isWorkKind(value: unknown): value is WorkKind {
  return WORK_KINDS.includes(value as WorkKind);
}
export const WORK_KIND_NAMES: Record<WorkKind, string> = {
  docx: 'Word document',
  pptx: 'PowerPoint presentation',
  xlsx: 'Excel workbook',
  pdf: 'PDF',
  png: 'Picture',
};
export const OFFICE_KINDS = ['docx', 'pptx', 'xlsx'] as const;
export type OfficeKind = (typeof OFFICE_KINDS)[number];
export function isOfficeKind(value: unknown): value is OfficeKind {
  return OFFICE_KINDS.includes(value as OfficeKind);
}

/** A citation as printed in a delivered work product. */
export type WorkCitation = {
  /** The S number the model used, for example 3 for [S3]. */
  ref: number;
  fileId: string;
  file: string;
  locator: string;
  text: string;
};

/** What the last check of a work product found. */
export type WorkCheck = {
  checkedAt: number;
  /** Citation markers found and matched to a passage. */
  citations: number;
  /** Markers that named no passage; they now read [citation needed]. */
  unconfirmed: number;
  /** Quotations whose wording was not found in the cited passage. */
  quoteMismatches: string[];
  /** Layout or file problems still present. */
  issues: string[];
};

export type VisualEdit = {
  title: string;
  accent: 'red' | 'blue' | 'teal';
  layout: 'standard' | 'compact' | 'spacious';
  items: { label: string; visible: boolean }[];
};

export type WorkProduct = {
  /** Integrity of the checked, immutable export and its printable copy. */
  indexedExport?: { file: string; pdf: string; sourceRows: string };
  id: string;
  projectId: string;
  title: string;
  kind: WorkKind;
  /** The file name counsel sees, for example "Case overview.pptx". */
  fileName: string;
  createdAt: number;
  updatedAt: number;
  /** Pages or slides rendered for the side pane, in order. */
  previews: number;
  delivered: boolean;
  /** A picture shown in the reply itself rather than as a file. */
  display?: 'inline';
  /** The immutable template and citations stay with the original work. */
  visualEdit?: VisualEdit;
  visualHistory?: VisualEdit[];
  revision?: string;
  /** Row boundaries measured in the delivered visual, in PNG pixels. */
  visualRows?: number[];
  check?: WorkCheck;
  citations?: WorkCitation[];
};

/** A picture made or captured for use in work products. */
export type WorkAsset = {
  id: string;
  projectId: string;
  name: string;
  width: number;
  height: number;
  /** Where it came from: a drawing, or a recording at a time. */
  origin:
    | { kind: 'drawing' }
    | {
        kind: 'frame';
        fileId: string;
        file: string;
        seconds: number;
        track?: number;
        /** Requested region before padding and scaling. */
        crop?: FrameRequest['crop'];
      };
};

export type RenderIssue = { kind: string; detail: string };
export type DrawRequest = {
  projectId: string;
  /** The passages the markers in the drawing refer to. */
  citations?: WorkCitation[];
  /** Self-contained HTML, SVG or both. */
  html: string;
  width: number;
  height: number;
  name?: string;
};
export type DrawResult = {
  asset: WorkAsset;
  issues: RenderIssue[];
  /** Markers that named no passage; they read [citation needed]. */
  unconfirmed?: number;
};

/** One engine operation, as the engine's batch format describes it. */
export type OfficeOperation = Record<string, unknown>;
export type OfficeRequest = {
  projectId: string;
  workId: string;
  operations?: OfficeOperation[];
  view?: 'outline' | 'text' | 'issues' | 'stats' | 'annotated';
  help?: string;
};
export type OfficeResult = { ok: boolean; output: string };

export type FrameRequest = {
  projectId: string;
  fileId: string;
  seconds: number;
  /** An indexed still must resolve to the cited picture on its own track. */
  sampled?: true;
  track?: number;
  /** A region of the frame from 0 to 1, for example a face. */
  crop?: { x: number; y: number; width: number; height: number };
  name?: string;
};

export type RoutePlace = { query: string };
export type RouteRequest = {
  projectId: string;
  places: RoutePlace[];
  mode: 'driving' | 'walking';
};
export type LocateRequest = {
  projectId: string;
  places: { query: string; note?: string; cite?: string }[];
};
/** Places found for a matter, kept for maps. */
export type PlaceSet = {
  places: {
    query: string;
    label: string;
    lat: number;
    lon: number;
    note?: string;
    cite?: string;
  }[];
  radiusMeters?: number;
};
export type LocateResult = PlaceSet & { placesId: string };

export type RouteResult = {
  places: { query: string; label: string; lat: number; lon: number }[];
  legs: { from: number; to: number; meters: number; seconds: number }[];
  meters: number;
  seconds: number;
  /** The route as [lon, lat] points, simplified. */
  shape: [number, number][];
  service: string;
  /** Names this route for a route_map picture. */
  routeId?: string;
  /** A map picture of the route with its places marked, when it could be drawn. */
  map?: { asset: string; width: number; height: number; attribution: string };
};

/** A picture from one of Ordin's designs, filled with data from the matter. */
export type VisualRequest = {
  projectId: string;
  template: string;
  title: string;
  subtitle?: string;
  kicker?: string;
  note?: string;
  data: Record<string, unknown>;
  /**
   * Make a picture for a slide or a document (asset:NAME) instead of a
   * picture in the reply; its markers become numbered citations now.
   */
  asset?: boolean;
  citations?: WorkCitation[];
};
export type VisualResult =
  | { work: WorkProduct }
  | { asset: WorkAsset; unconfirmed: number };

export type WorkResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export type IndexedDocumentRequest = {
  projectId: string;
  title: string;
  kind: 'pdf' | 'docx';
  content: 'transcript' | 'inventory';
  files: { id: string; name: string; sha256?: string }[];
  /** Non-case files belong to this Quick chat only. */
  quick?: true;
};
export type IndexedDocumentResult = {
  work: WorkProduct;
  files: {
    id: string;
    segments: number;
    gaps: string[];
    firstRange?: string;
  }[];
};
export interface WorkBridge {
  indexedDocument(
    request: IndexedDocumentRequest
  ): Promise<WorkResult<IndexedDocumentResult>>;
  create(
    projectId: string,
    kind: WorkKind,
    title: string,
    display?: 'inline'
  ): Promise<WorkResult<WorkProduct>>;
  list(projectId: string): Promise<WorkResult<WorkProduct[]>>;
  get(projectId: string, workId: string): Promise<WorkResult<WorkProduct>>;
  office(request: OfficeRequest): Promise<WorkResult<OfficeResult>>;
  draw(request: DrawRequest): Promise<WorkResult<DrawResult>>;
  /** Make a PDF or picture work product from HTML. */
  drawWork(
    projectId: string,
    workId: string,
    html: string,
    page: { width: number; height: number }
  ): Promise<WorkResult<{ issues: RenderIssue[] }>>;
  frame(request: FrameRequest): Promise<WorkResult<WorkAsset>>;
  route(request: RouteRequest): Promise<WorkResult<RouteResult>>;
  /** Finds places for a places or radius map. */
  locate(request: LocateRequest): Promise<WorkResult<LocateResult>>;
  /** A picture work product from a design; deliver it to render. */
  visual(request: VisualRequest): Promise<WorkResult<VisualResult>>;
  /** Layout and file checks; does not change the file. */
  inspect(
    projectId: string,
    workId: string
  ): Promise<WorkResult<{ issues: string[]; text: string }>>;
  /**
   * Replace citation markers, stamp Ordin's document properties, render the
   * previews and mark the work delivered.
   */
  deliver(
    projectId: string,
    workId: string,
    citations: WorkCitation[],
    check: Omit<WorkCheck, 'checkedAt' | 'citations' | 'unconfirmed'>
  ): Promise<WorkResult<WorkProduct>>;
  /** The text of the work, for citation and quotation checks. */
  text(projectId: string, workId: string): Promise<WorkResult<string>>;
  editVisual(
    projectId: string,
    workId: string,
    updatedAt: number,
    edit: VisualEdit | 'undo'
  ): Promise<WorkResult<WorkProduct>>;
  saveAs(
    projectId: string,
    workId: string,
    pdf?: boolean | 'pptx'
  ): Promise<WorkResult<boolean>>;
  openExternally(
    projectId: string,
    workId: string
  ): Promise<WorkResult<boolean>>;
  remove(projectId: string, workId: string): Promise<WorkResult<boolean>>;
}

declare global {
  interface Window {
    ordinWork?: WorkBridge;
  }
}

/** The address the side pane loads a preview page from. */
export function workPreviewUrl(
  projectId: string,
  workId: string,
  page: number,
  version: number
) {
  return (
    'ordin-shell://workspace/work/' +
    encodeURIComponent(projectId) +
    '/' +
    encodeURIComponent(workId) +
    '/preview-' +
    page +
    '.png?v=' +
    version
  );
}
