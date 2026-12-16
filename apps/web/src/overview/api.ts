import { cachedJson } from '../api/client';
import type { BreadthPayload, SeriesBars } from './model';

/** The universes list changes once a night; the screen keeps a minute. */
export const BREADTH_TTL_MS = 60_000;
/** Sessions drawn per breadth series. */
export const BREADTH_BARS = 60;

/** `GET /api/breadth/universes`. */
export const getBreadthUniverses = (): Promise<BreadthPayload> =>
  cachedJson<BreadthPayload>('/breadth/universes', BREADTH_TTL_MS);

/** Last daily values of a `BREADTH:` series (`GET /api/bars`). */
export const getBreadthBars = (symbol: string): Promise<SeriesBars> =>
  cachedJson<SeriesBars>(
    `/bars?symbol=${encodeURIComponent(symbol)}&interval=1d&limit=${BREADTH_BARS}`,
    BREADTH_TTL_MS,
  );
