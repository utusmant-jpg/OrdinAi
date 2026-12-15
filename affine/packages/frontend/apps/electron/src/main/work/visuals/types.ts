import type { PlaceSet, RouteResult } from '../../../shared/ordin-work';
import type { VisualInput } from './theme';

export type { PlaceSet };

export type VisualContext = {
  /** A picture made earlier (asset:NAME) as a data URL, if it exists. */
  asset(name: string): string | undefined;
  route(id: string): RouteResult | undefined;
  places(id: string): PlaceSet | undefined;
};

export type BuiltVisual = {
  html: string;
  width: number;
  /** Fixed height; without it the picture is as tall as its content. */
  height?: number;
  /** Web hosts this picture may load from (a map's tiles), after consent. */
  allowHosts?: string[];
  /** The page sets window.__ordinReady when it has finished drawing. */
  waitReady?: boolean;
};

export type Template = {
  name: string;
  /** When to use it, for the model. */
  summary: string;
  /** The data it takes, for the model. */
  data: string;
  build(
    input: VisualInput,
    data: Record<string, unknown>,
    ctx: VisualContext
  ): BuiltVisual;
};
