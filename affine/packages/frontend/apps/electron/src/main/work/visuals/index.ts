import {
  caseSnapshot,
  elementsChecklist,
  evidenceGallery,
  peopleCards,
  processSteps,
  quoteCard,
  statCards,
  table,
} from './cards';
import { activityHeatmap, callActivity, chart, comparisonBars } from './charts';
import { accountsComparison, discrepancyMatrix } from './compare';
import { peopleGraph } from './graph';
import { placesMap, radiusMap, routeMap, VisualDataError } from './maps';
import { sceneLayout } from './scene';
import { clockMinutes, num, rec, str, type VisualInput } from './theme';
import { chronologyChart, swimlaneTimeline } from './time';
import type { BuiltVisual, Template, VisualContext } from './types';

export { VisualDataError } from './maps';
export type { BuiltVisual, PlaceSet, Template, VisualContext } from './types';

/**
 * The visual kit: finished designs that the model fills with data. A picture
 * from a template costs one short tool call and looks the same every time;
 * the model only writes HTML itself (draw) for something no template covers.
 */
export const TEMPLATES: Template[] = [
  swimlaneTimeline,
  chronologyChart,
  accountsComparison,
  discrepancyMatrix,
  peopleGraph,
  peopleCards,
  routeMap,
  placesMap,
  radiusMap,
  sceneLayout,
  statCards,
  caseSnapshot,
  chart,
  comparisonBars,
  callActivity,
  activityHeatmap,
  evidenceGallery,
  quoteCard,
  processSteps,
  elementsChecklist,
  table,
];
const BY_NAME = new Map(TEMPLATES.map(t => [t.name, t]));
export const TEMPLATE_NAMES = TEMPLATES.map(t => t.name);

/** The catalogue for the model: one line per template with its data. */
export function templateCatalogue() {
  return TEMPLATES.map(t => `- ${t.name}: ${t.summary}\n  data ${t.data}`).join(
    '\n'
  );
}

export type VisualRequest = VisualInput & {
  template: string;
  data: Record<string, unknown>;
};

export function checkVisualRequest(value: unknown): VisualRequest {
  const x =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : {};
  const template = str(x.template, 40);
  if (!BY_NAME.has(template))
    throw new VisualDataError(
      'Unknown template "' +
        template +
        '". Use one of: ' +
        TEMPLATE_NAMES.join(', ') +
        '.'
    );
  // Never silently cut off a qualifier or source reference in a caption.
  function caption(field: string, limit: number) {
    const text = str(x[field], limit + 1);
    if (text.length > limit)
      throw new VisualDataError(
        'Shorten the ' + field + ' to ' + limit + ' characters or fewer.'
      );
    return text;
  }
  const title = caption('title', 200);
  if (!title)
    throw new VisualDataError(
      'Give the picture a title that says what it shows.'
    );
  const data =
    x.data && typeof x.data === 'object' && !Array.isArray(x.data)
      ? (x.data as Record<string, unknown>)
      : undefined;
  if (!data)
    throw new VisualDataError(
      'Give "data" as an object, in the shape the template asks for.'
    );
  return {
    template,
    title,
    subtitle: caption('subtitle', 400) || undefined,
    kicker: caption('kicker', 160) || undefined,
    note: caption('note', 400) || undefined,
    data,
  };
}

export function buildVisual(
  request: VisualRequest,
  ctx: VisualContext
): BuiltVisual {
  const template = BY_NAME.get(request.template);
  if (!template)
    throw new VisualDataError('Unknown template "' + request.template + '".');
  const { data, template: _name, ...input } = request;
  // Reject ambiguous alignment rather than silently moving a fact into a
  // different lane or column, or omitting items beyond a template's limit.
  const rows = (key: string, max: number) => {
    const list = data[key];
    if (!Array.isArray(list) || !list.length || list.length > max)
      throw new VisualDataError(
        'Give 1 to ' +
          max +
          ' ' +
          key +
          '. Split larger sets into separate pictures.'
      );
    return list.map(rec);
  };
  const label = (value: unknown, max: number) => {
    if (typeof value !== 'string' || !value.trim() || value.length > max)
      throw new VisualDataError(
        'Use a nonempty label of up to ' + max + ' characters.'
      );
  };
  if (
    _name === 'chart' ||
    _name === 'comparison_bars' ||
    _name === 'activity_heatmap'
  ) {
    const points =
      _name === 'chart'
        ? rows('points', 400)
        : _name === 'comparison_bars'
          ? rows('bars', 12)
          : rows('cells', 1000);
    for (const point of points) {
      const reading = num(_name === 'chart' ? point.y : point.value);
      if (reading === undefined || (_name !== 'chart' && reading < 0))
        throw new VisualDataError(
          'Use an explicit numeric reading for each point. Omit unknown readings and put units in their own field.'
        );
      if (_name === 'chart') label(String(point.x ?? ''), 60);
      if (_name === 'comparison_bars') label(point.label, 80);
    }
  }
  if (_name === 'chronology_chart' || _name === 'swimlane_timeline') {
    const lanes = _name === 'swimlane_timeline' ? rows('lanes', 8) : undefined;
    const dates = new Set<string>();
    for (const event of rows('events', lanes ? 60 : 24)) {
      label(event.label, lanes ? 120 : 100);
      if (!lanes) {
        if (clockMinutes(event.time) === undefined)
          throw new VisualDataError(
            'Give a valid time for every event, or use process_steps for an untimed sequence.'
          );
        dates.add(String(event.time).match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? '');
      } else {
        const lane = event.lane;
        const index =
          typeof lane === 'number'
            ? lane
            : lanes.findIndex(x => x.name === lane);
        if (!Number.isInteger(index) || !lanes[index])
          throw new VisualDataError('Choose an existing lane for each event.');
      }
    }
    if (dates.size > 1)
      throw new VisualDataError(
        'Use one day per clock chart. Use a sequence for events across dates.'
      );
  }
  if (
    _name === 'accounts_comparison' ||
    _name === 'discrepancy_matrix' ||
    _name === 'table'
  ) {
    const table = _name === 'table';
    const matrix = _name === 'discrepancy_matrix';
    const columns = rows(
      table ? 'columns' : 'sources',
      table ? 8 : matrix ? 6 : 5
    );
    const list = rows(matrix ? 'facts' : 'rows', table ? 60 : matrix ? 16 : 14);
    list.forEach((row, i) => {
      const values = table
        ? (data.rows as unknown[])[i]
        : matrix
          ? row.cells
          : row.values;
      if (
        table &&
        Array.isArray(values) &&
        values.some(
          cell =>
            cell != null &&
            ((typeof cell !== 'string' && typeof cell !== 'number') ||
              String(cell).length > 1200)
        )
      )
        throw new VisualDataError(
          'Use text or numbers of up to 1,200 characters per cell.'
        );
      if (!Array.isArray(values) || values.length !== columns.length)
        throw new VisualDataError(
          'Supply one cell for each column in row ' + (i + 1) + '.'
        );
    });
    if (
      table &&
      data.cites !== undefined &&
      (!Array.isArray(data.cites) || data.cites.length !== list.length)
    )
      throw new VisualDataError('Align each table citation with its row.');
  }
  if (_name === 'scene_layout') {
    const coordinate = (value: unknown) =>
      typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= 0 &&
      value <= 100;
    for (const item of rows('items', 30)) {
      if (!coordinate(item.x) || !coordinate(item.y))
        throw new VisualDataError(
          'Omit items without source positions. Give x and y from 0 to 100.'
        );
    }
    if (Array.isArray(data.arrows))
      for (const arrow of data.arrows) {
        for (const point of [rec(arrow).from, rec(arrow).to]) {
          if (
            !Array.isArray(point) ||
            point.length !== 2 ||
            !point.every(coordinate)
          )
            throw new VisualDataError(
              'Give each arrow two known positions inside the scene.'
            );
        }
      }
  }
  if (_name === 'people_graph') {
    rows('people', 16).forEach(x => label(x.name, 60));
    rows('links', 40).forEach(x => label(x.label, 50));
  }
  if (_name === 'witness_cards')
    rows('people', 9).forEach(x => label(x.name, 60));
  if (_name === 'process_steps')
    rows('steps', 10).forEach(x => label(x.title, 80));
  return template.build(input, data, ctx);
}
