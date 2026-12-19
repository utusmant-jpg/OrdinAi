import type {
  VisualEdit,
  WorkAsset,
  WorkCitation,
} from '../../../shared/ordin-work';
import { markerRefs } from '../citations';
import { WorkError } from '../store';
import type { VisualRequest } from './index';
import { cite, rec } from './theme';

const accents = { red: '#c8102e', blue: '#174787', teal: '#12615d' };
const spacing = { standard: 26, compact: 14, spacious: 40 };
const fields: Record<string, string> = {
  events: 'label',
  links: 'label',
  steps: 'title',
  items: 'caption',
  stats: 'label',
  facts: 'fact',
  rows: 'topic',
  people: 'name',
  elements: 'element',
};
function editable(input: VisualRequest) {
  const key = Object.keys(fields).find(k => {
    const values = input.data[k];
    return (
      Array.isArray(values) &&
      values.length > 0 &&
      values.length <= 100 &&
      values.every(row => typeof rec(row)[fields[k]] === 'string')
    );
  });
  return key
    ? {
        key,
        field: fields[key],
        rows: input.data[key] as Record<string, unknown>[],
      }
    : undefined;
}
export function initialEdit(input: VisualRequest): VisualEdit {
  const group = editable(input);
  return {
    title: input.title,
    accent: 'red',
    layout: 'standard',
    items: group
      ? group.rows.map(row => ({
          label: String(row[group.field]),
          visible: true,
        }))
      : [],
  };
}

function cleanLabel(original: string, value: unknown) {
  if (value === original) return original;
  if (typeof value !== 'string' || !value.trim() || value.length > 200)
    throw new WorkError('Use a label of 1 to 200 characters.');
  if (markerRefs(original).join() !== markerRefs(value).join())
    throw new WorkError('Keep the original source markers in the label.');
  const numbers = (s: string) => s.match(/\d+(?:[.:/-]\d+)*/g)?.join('|');
  if (numbers(original) !== numbers(value))
    throw new WorkError(
      'Keep the source dates, times and identifiers unchanged.'
    );
  return value.trim();
}

/** Only display fields are accepted from the preview. Every edit starts from
 * the original records so hidden rows keep their own references on undo. */
export function applyEdit(
  original: VisualRequest,
  edit: VisualEdit,
  citations: WorkCitation[],
  standalone = false
) {
  const group = editable(original);
  if (
    !edit ||
    !Object.hasOwn(accents, edit.accent) ||
    !Object.hasOwn(spacing, edit.layout) ||
    !Array.isArray(edit.items) ||
    edit.items.length !== (group?.rows.length ?? 0)
  )
    throw new WorkError('Reopen the preview and try the edit again.');
  const validate = (before: string, after: string) => {
    if (!standalone) return cleanLabel(before, after);
    if (
      typeof after !== 'string' ||
      !after.trim() ||
      after.length > 200 ||
      /\[\s*[SR]\d+/i.test(after)
    )
      throw new WorkError(
        'Use a label of up to 200 characters without case citation markers.'
      );
    return after.trim();
  };
  const title = validate(original.title, edit.title);
  let changed = title !== original.title;
  const data = { ...original.data };
  if (group) {
    const rows = group.rows.flatMap((row, index) => {
      const item = edit.items[index];
      if (!item || typeof item.visible !== 'boolean')
        throw new WorkError('Choose which items to show.');
      const label = validate(String(row[group.field]), item.label);
      if (!standalone && label !== row[group.field]) {
        const cells = Array.isArray(row.values)
          ? row.values
          : Array.isArray(row.cells)
            ? row.cells
            : [];
        const refs = markerRefs(
          cite(row.cite) +
            row[group.field] +
            cells.map(cell => cite(rec(cell).cite)).join('')
        );
        const phrase = label
          .replace(/\[\s*S[^\]]*\]/gi, '')
          .trim()
          .toLowerCase();
        if (
          !phrase ||
          !citations.some(
            c =>
              refs.includes(c.ref) &&
              c.text
                .toLowerCase()
                .split(/(?<=[.!?])\s+|\n+/)
                .some(
                  line =>
                    line.trim().replace(/[.!?]$/, '') ===
                    phrase.replace(/[.!?]$/, '')
                )
          )
        )
          throw new WorkError(
            'Use wording from this item’s cited passage or keep its original label.'
          );
        changed = true;
      }
      if (!item.visible) changed = true;
      return item.visible ? [{ ...row, [group.field]: label }] : [];
    });
    if (!rows.length) throw new WorkError('Keep at least one item visible.');
    data[group.key] = rows;
  }
  return {
    request: { ...original, title, data },
    changed,
    style(html: string) {
      const styled = html.replace(/<style>[\s\S]*?<\/style>/, css =>
        css.replace(/#c8102e/gi, accents[edit.accent])
      );
      return styled
        .replace(
          '</head>',
          '<style>.ov-head{margin-bottom:' +
            spacing[edit.layout] +
            'px}.ov{padding-top:' +
            (spacing[edit.layout] + 18) +
            'px}</style></head>'
        )
        .replace(
          '</main>',
          (changed
            ? '<div class="ov-foot">Edited demonstrative · Check changes against the sources</div>'
            : '') + '</main>'
        );
    },
  };
}

/** Frame labels come from the evidence asset, never model-provided guesses. */
export function bindFrames(
  input: VisualRequest,
  asset: (name: string) => WorkAsset | undefined,
  citations: WorkCitation[]
) {
  if (input.template !== 'evidence_gallery') return input;
  const items = input.data.items;
  if (!Array.isArray(items) || !items.length || items.length > 9)
    throw new WorkError('Choose one to nine stills from the case.');
  const files = new Set<string>();
  const sync = input.data.synchronized === true;
  if (sync && items.length < 2)
    throw new WorkError('Choose stills from at least two cameras.');
  let reference: number | undefined;
  return {
    ...input,
    data: {
      ...input.data,
      items: items.map(item => {
        const x = rec(item);
        const origin = asset(String(x.asset ?? ''))?.origin;
        if (origin?.kind !== 'frame')
          throw new WorkError(
            'Capture each still from an original with capture_frame first.'
          );
        const refs = markerRefs(cite(x.cite) + String(x.caption));
        for (const ref of refs) {
          const passage = citations.find(
            c => c.ref === ref && c.fileId === origin.fileId
          );
          if (!passage)
            throw new WorkError(
              'Each still must cite its own recording or photograph.'
            );
          const clock = /\bFrame at (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/i.exec(
            passage.locator
          );
          if (clock) {
            const seconds =
              Number(clock[1]) * 3600 +
              Number(clock[2]) * 60 +
              Number(clock[3]);
            const track = /\btrack (\d+)/i.exec(passage.locator);
            if (
              track &&
              origin.track !== undefined &&
              Number(track[1]) !== origin.track
            )
              throw new WorkError(
                'The cited frame belongs to a different video track.'
              );
            const units = Math.round(seconds * 1e6) % 1000 === 0 ? 1000 : 1e6;
            if (
              Math.round(seconds * units) !== Math.round(origin.seconds * units)
            )
              throw new WorkError(
                'The cited frame is at a different time. Cite this moment or omit the caption.'
              );
          }
        }
        const time = /\.(?:png|jpe?g|webp|gif|bmp|tiff?)$/i.test(origin.file)
          ? ''
          : origin.seconds + ' s elapsed';
        if (sync) {
          if (
            !time ||
            files.has(origin.fileId) ||
            typeof x.offsetSeconds !== 'number' ||
            !Number.isFinite(x.offsetSeconds)
          )
            throw new WorkError(
              'Use distinct recordings and specify each offset in seconds.'
            );
          files.add(origin.fileId);
          const adjusted = origin.seconds - x.offsetSeconds;
          reference ??= adjusted;
          if (Math.abs(reference - adjusted) > 0.04)
            throw new WorkError(
              'These frames differ by more than 40 ms after applying the offsets.'
            );
        }
        return {
          ...x,
          caption: refs.length ? x.caption : '',
          file: origin.file,
          time: sync
            ? time + ' · supplied offset ' + x.offsetSeconds + ' s'
            : time,
          cropped: !!origin.crop,
        };
      }),
    },
  };
}
