import { createBucketContext, type SeriesStore, type SymbolInfo } from '@tickerglass/engine';

const VWAP_TYPES = new Set(['vwap', 'anchored-vwap']);
/** Newest bars looked at: several days of 5-minute bars, a day and more of 1-minute ones. */
const SCAN_BARS = 2000;

export const isVwap = (type: string): boolean => VWAP_TYPES.has(type);

/**
 * Whether the chart shows pre-market bars that all lack volume while regular ones have it (Yahoo
 * sends none outside regular hours): a VWAP has nothing to weight there. Only bars before the
 * open are judged, since the stored close may be an early one.
 */
export function lacksExtendedVolume(
  store: Pick<SeriesStore, 'length' | 'time' | 'volume'>,
  info: Pick<SymbolInfo, 'timezone' | 'session'> | null,
): boolean {
  const m = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(info?.session ?? '');
  if (!info || !m) return false;
  const open = Number(m[1]) * 3600 + Number(m[2]) * 60;
  const close = Number(m[3]) * 3600 + Number(m[4]) * 60;
  if (open >= close) return false; // overnight: no pre-market
  const ctx = createBucketContext({ timezone: info.timezone ?? null, session: null });
  let early = false;
  let regular = false;
  for (let i = store.length - 1; i >= Math.max(0, store.length - SCAN_BARS); i--) {
    const t = store.time[i]!;
    const hasVolume = store.volume[i]! > 0;
    if ((t + ctx.offset(t)) % 86_400 < open) {
      if (hasVolume) return false;
      early = true;
    } else if (hasVolume) regular = true;
  }
  return early && regular;
}
