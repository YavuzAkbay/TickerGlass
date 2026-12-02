// TPO (market profile) study outputs: how many time brackets traded at each
// price of a session. Rows, point of control and value area follow the volume
// profile (drawings/tools/volume-profile.ts); `values[id]` marks session starts.
import {
  pointOfControl,
  profileRows,
  rowPrice,
  valueAreaRows,
  type VolumeProfileOptions,
} from '../drawings/tools/volume-profile';
import { rowYs } from '../drawings/tools/vp-common';
import type { DrawingBarData } from '../drawings/types';
import type { StudyDrawContext } from './render';
import type { Study } from './study';
import type { StudyVolumeProfileMeta } from './types';
import { MIN_SESSION_PX, periodProfiles, sessionPeriods } from './volume-profile';

export interface TpoOptions extends VolumeProfileOptions {
  /** Bracket length in minutes. */
  bracket: number;
  /** Brackets forming the initial balance (0: none). */
  ibBrackets: number;
}

export interface TpoProfile {
  /** First and last bar of the session. */
  from: number;
  to: number;
  /** Bottom price of row 0 and the row height (price units; 0 when flat at one price). */
  start: number;
  rowSize: number;
  rows: number;
  /** Lowest low / highest high of the session. */
  low: number;
  high: number;
  /** Per row, the brackets that touched it (ascending bracket numbers, 0 = first). */
  marks: number[][];
  totalMarks: number;
  /** Most marks in one row. */
  maxRow: number;
  /** Row indices: point of control, value area low (bottom row) and high (top row). */
  poc: number;
  val: number;
  vah: number;
  /** Range of the initial balance brackets, or null (hidden or no bars in them). */
  ib: { low: number; high: number } | null;
}

/** Letter of bracket `i`: A-Z, then a-z, then repeating. */
export function tpoLetter(i: number): string {
  const k = i % 52;
  return String.fromCharCode(k < 26 ? 65 + k : 97 + k - 26);
}

const priced = (bars: DrawingBarData, i: number) =>
  Number.isFinite(bars.low[i]!) && Number.isFinite(bars.high[i]!);

/**
 * TPO profile of the session in bars [from, to] (inclusive, clamped to the
 * data), or null without a bar with finite prices. Brackets are counted in time
 * from bar `from`; each marks every row its high-low range touches once.
 */
export function computeTpoProfile(
  bars: DrawingBarData,
  from: number,
  to: number,
  o: TpoOptions,
): TpoProfile | null {
  const lo = Math.max(0, from);
  const hi = Math.min(bars.length - 1, to);
  if (lo > hi) return null;
  const seconds = (o.bracket > 0 ? o.bracket : 30) * 60;
  const t0 = bars.time[lo]!;
  /** Brackets with bars, in time order. */
  const brackets: { n: number; low: number; high: number }[] = [];
  let low = Infinity;
  let high = -Infinity;
  for (let i = lo; i <= hi; i++) {
    if (!priced(bars, i)) continue;
    const l = Math.min(bars.low[i]!, bars.high[i]!);
    const h = Math.max(bars.low[i]!, bars.high[i]!);
    const n = Math.floor((bars.time[i]! - t0) / seconds);
    const last = brackets[brackets.length - 1];
    if (last && last.n === n) {
      last.low = Math.min(last.low, l);
      last.high = Math.max(last.high, h);
    } else brackets.push({ n, low: l, high: h });
    low = Math.min(low, l);
    high = Math.max(high, h);
  }
  if (brackets.length === 0) return null;

  const { start, rowSize, rows } = profileRows(low, high, o);
  // The epsilon keeps a price on a row boundary in the row starting there.
  const rowOf = (price: number) =>
    rowSize > 0 ? Math.min(rows - 1, Math.max(0, Math.floor((price - start) / rowSize + 1e-9))) : 0;
  const marks: number[][] = Array.from({ length: rows }, () => []);
  let totalMarks = 0;
  let ibLow = Infinity;
  let ibHigh = -Infinity;
  for (const b of brackets) {
    for (let r = rowOf(b.low); r <= rowOf(b.high); r++) {
      marks[r]!.push(b.n);
      totalMarks++;
    }
    if (b.n < o.ibBrackets) {
      ibLow = Math.min(ibLow, b.low);
      ibHigh = Math.max(ibHigh, b.high);
    }
  }
  const totals = marks.map((m) => m.length);
  const poc = pointOfControl(totals);
  const { val, vah } = valueAreaRows(totals, poc, totalMarks, o.valueArea);
  return {
    from: lo,
    to: hi,
    start,
    rowSize,
    rows,
    low,
    high,
    marks,
    totalMarks,
    maxRow: totals[poc]!,
    poc,
    val,
    vah,
    ib: ibHigh >= ibLow ? { low: ibLow, high: ibHigh } : null,
  };
}

interface CacheEntry {
  time: ArrayLike<number>;
  high: ArrayLike<number>;
  length: number;
  to: number;
  /** Options and the session's last bar (updates in place on realtime ticks). */
  key: unknown[];
  profile: TpoProfile | null;
}

/** Above MAX_SESSION_PROFILES; apart from the volume profile cache so they don't evict each other. */
const CACHE_SIZE = 64;
const cache = new Map<string, CacheEntry>();

function cachedTpoProfile(
  id: string,
  bars: DrawingBarData,
  from: number,
  to: number,
  o: TpoOptions,
): TpoProfile | null {
  const key = [
    o.rowsLayout,
    o.rows,
    o.rowSize,
    o.valueArea,
    o.bracket,
    o.ibBrackets,
    bars.time[to],
    bars.high[to],
    bars.low[to],
  ];
  const e = cache.get(id);
  if (
    e &&
    e.time === bars.time &&
    e.high === bars.high &&
    e.length === bars.length &&
    e.to === to &&
    e.key.every((v, i) => Object.is(v, key[i]))
  )
    return e.profile;
  const profile = computeTpoProfile(bars, from, to, o);
  cache.delete(id);
  if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value!);
  cache.set(id, { time: bars.time, high: bars.high, length: bars.length, to, key, profile });
  return profile;
}

/** Drop memoised profiles (tests). */
export function clearTpoProfileCache(): void {
  cache.clear();
}

/**
 * TPO profiles of an output for the view [v0, v1] (logical bar indices), one per
 * marked session, memoised so a live tick only recomputes the session it falls in.
 */
export function studyTpoProfiles(
  study: Study,
  o: StudyVolumeProfileMeta,
  dc: Pick<StudyDrawContext, 'bars' | 'limit'>,
  v0: number,
  v1: number,
  minPx = 0,
  barSpacing = 1,
): TpoProfile[] {
  const limit = Math.min(dc.limit, dc.bars.length);
  const vals = study.values[o.id];
  if (limit <= 0 || !vals) return [];
  const opts: TpoOptions = { ...o, bracket: o.bracket ?? 30, ibBrackets: o.ibBrackets ?? 2 };
  // Only periods starting at a marked bar: nothing is marked when the bars don't fit the bracket.
  const periods = sessionPeriods(vals, limit).filter(([a]) => !Number.isNaN(vals[a] ?? NaN));
  return periodProfiles(periods, v0, v1, minPx, barSpacing, (a, b) =>
    cachedTpoProfile(`${study.id}:${o.id}:${a}`, dc.bars, a, b, opts),
  );
}

/** Widest cell, px. */
const MAX_CELL_PX = 16;
/** Smallest cell width and row height that show letters, px. */
const LETTER_MIN_W = 7;
const LETTER_MIN_H = 8;
const MAX_FONT_PX = 11;
/** Narrower cells are merged into one block per row. */
const MIN_CELL_PX = 2;
const IB_PX = 3;

export function drawTpoProfile(
  dc: StudyDrawContext,
  study: Study,
  o: StudyVolumeProfileMeta,
): void {
  const ts = dc.timeScale;
  const v0 = Math.floor(ts.xToLogical(0));
  const v1 = Math.ceil(ts.xToLogical(dc.width));
  const profiles = studyTpoProfiles(study, o, dc, v0, v1, MIN_SESSION_PX, ts.barSpacing);
  if (profiles.length === 0) return;
  const ctx = dc.ctx;
  // Laid out in CSS px; study draws use device px.
  ctx.save();
  ctx.scale(dc.dpr, dc.dpr);
  for (const p of profiles) drawProfile(dc, o, p);
  ctx.restore();
}

function drawProfile(dc: StudyDrawContext, o: StudyVolumeProfileMeta, p: TpoProfile): void {
  const { ctx, timeScale: ts } = dc;
  const g = { priceToY: (price: number) => dc.priceScale.priceToY(price) };
  const [cells = '', ibColor = '', vaCells = '', , pocColor = ''] = o.colors;
  const left = ts.indexToX(p.from);
  const right = ts.indexToX(p.to);
  const width = Math.max(right - left, ts.barSpacing);
  const percent = Math.min(100, Math.max(1, o.widthPercent));
  const cellW = Math.min(MAX_CELL_PX, (width * percent) / 100 / p.maxRow);
  const x0 = left + 1;
  for (let r = 0; r < p.rows; r++) {
    const marks = p.marks[r]!;
    if (marks.length === 0) continue;
    const [top, bottom] = rowYs(g, p, r);
    if (bottom < 0 || top > dc.height) continue;
    const rowH = bottom - top;
    // 1 px gaps between rows and cells when they are large enough.
    const h = rowH > 3 ? rowH - 1 : rowH;
    const fill = r === p.poc ? pocColor : r >= p.val && r <= p.vah ? vaCells : cells;
    ctx.fillStyle = fill;
    if (cellW < MIN_CELL_PX) {
      ctx.fillRect(x0, top, marks.length * cellW, h);
      continue;
    }
    const letters = cellW >= LETTER_MIN_W && rowH >= LETTER_MIN_H;
    if (letters) {
      const size = Math.floor(Math.min(MAX_FONT_PX, rowH, cellW + 1));
      ctx.font = `${size}px ${dc.theme.fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
    }
    for (let k = 0; k < marks.length; k++) {
      const x = x0 + k * cellW;
      if (x > dc.width) break;
      if (x + cellW < 0) continue;
      ctx.fillStyle = fill;
      ctx.fillRect(x, top, cellW - 1, h);
      if (!letters) continue;
      ctx.fillStyle = dc.theme.text;
      ctx.fillText(tpoLetter(marks[k]!), x + (cellW - 1) / 2, top + h / 2);
    }
  }
  // POC line from the end of its cells to the session's last bar, clear of the letters.
  const pocEnd = x0 + p.maxRow * cellW;
  if (right > pocEnd) {
    ctx.fillStyle = pocColor;
    ctx.fillRect(pocEnd, g.priceToY(rowPrice(p, p.poc + 0.5)) - 0.5, right - pocEnd, 1);
  }
  if (p.ib) {
    const top = g.priceToY(p.ib.high);
    const bottom = g.priceToY(p.ib.low);
    ctx.fillStyle = ibColor;
    ctx.fillRect(x0 - IB_PX - 1, Math.min(top, bottom), IB_PX, Math.max(1, Math.abs(bottom - top)));
  }
}
