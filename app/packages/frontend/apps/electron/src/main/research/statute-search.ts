import type { ResearchSource } from '../../shared/ordin-research';
import { systemFetch } from '../network';
import { cornellStatute } from './cornell-uscode';
import { govInfoStatute } from './govinfo';
import { houseStatute } from './house-uscode';
import type { Section } from './statute-record';

export async function publicStatuteSource(
  section: Section,
  signal: AbortSignal,
  transport: typeof fetch = systemFetch,
  sourceTimeoutMs = 8000
): Promise<ResearchSource | undefined> {
  const house = await houseStatute(
    section,
    AbortSignal.any([signal, AbortSignal.timeout(sourceTimeoutMs)]),
    transport
  ).catch(() => undefined);
  signal.throwIfAborted();
  if (house?.excerpt) return house;
  const govInfo = await govInfoStatute(
    section,
    AbortSignal.any([signal, AbortSignal.timeout(sourceTimeoutMs)]),
    transport
  ).catch(() => undefined);
  signal.throwIfAborted();
  if (govInfo?.excerpt) return govInfo;
  const cornell = await cornellStatute(
    section,
    AbortSignal.any([signal, AbortSignal.timeout(sourceTimeoutMs)]),
    transport
  ).catch(() => undefined);
  signal.throwIfAborted();
  return cornell ?? govInfo;
}
