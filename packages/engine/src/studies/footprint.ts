// Footprint study output: buy and sell volume at each price inside every bar.
// The levels come from the host (`chart.setFootprint`), keyed by bar open
// time, so they need no per-bar study values and survive history prepends.
import type { StudyDrawContext } from './render';
import type { StudyFootprintMeta } from './types';

/** `[price, buy, sell]`; `price` is the lower edge of the row. */
export type FootprintRow = readonly [number, number, number];

export interface FootprintData {
  step: number;
  /** Bar open time (unix s) -> rows ascending by price: [price, buy, sell]. */
  bars: ReadonlyMap<number, readonly FootprintRow[]>;
}

/** Bar slot widths (CSS px) from which numbers, then cells, are drawn. */
export const FOOTPRINT_NUMBERS_PX = 44;
export const FOOTPRINT_CELLS_PX = 12;
/** Lowest readable row (CSS px): rows are merged until they reach it. */
export const FOOTPRINT_NUMBER_ROW_PX = 11;
export const FOOTPRINT_CELL_ROW_PX = 3;

export type FootprintDetail = 'numbers' | 'cells' | 'marks';

export function footprintDetail(barSpacing: number): FootprintDetail {
  if (barSpacing >= FOOTPRINT_NUMBERS_PX) return 'numbers';
  return barSpacing >= FOOTPRINT_CELLS_PX ? 'cells' : 'marks';
}

const UNITS = ['', 'K', 'M', 'B', 'T'] as const;

/**
 * A size in at most about five characters, as a footprint cell has little
 * room: three significant digits from 1 up, three decimals below.
 */
export function footprintSize(v: number): string {
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (a === 0) return '0';
  if (a < 0.0005) return `${sign}<.001`;
  if (a < 0.9995) return sign + a.toFixed(3).replace(/0+$/, '').slice(1);
  let unit = 0;
  let x = a;
  while (x >= 999.5 && unit < UNITS.length - 1) {
    x /= 1000;
    unit++;
  }
  const digits = x >= 99.95 ? 0 : x >= 9.995 ? 1 : 2;
  return `${sign}${Number(x.toFixed(digits))}${UNITS[unit]}`;
}

export interface FootprintCell {
  /** Row index: price / (step * group), rounded down. */
  row: number;
  buy: number;
  sell: number;
  /** Diagonal imbalance: bought here vs sold one row below. */
  buyImbalance: boolean;
  /** Sold here vs bought one row above. */
  sellImbalance: boolean;
  buyText: string;
  sellText: string;
}

export interface FootprintBar {
  /** Ascending by price; only rows with trades. */
  cells: FootprintCell[];
  /** Index in `cells` of the busiest price. */
  poc: number;
  delta: number;
  total: number;
}

/**
 * Rows of one bar merged into groups of `group` price steps, with the busiest
 * price and the imbalances at `ratio` or above (0: none). A row next to one
 * without trades compares against zero; the outer rows of the bar have no
 * neighbour and are never marked on that side. Null without any volume.
 */
export function footprintBar(
  rows: readonly FootprintRow[],
  step: number,
  group: number,
  ratio: number,
): FootprintBar | null {
  const cells: FootprintCell[] = [];
  let delta = 0;
  let total = 0;
  for (const [price, buy, sell] of rows) {
    if (!Number.isFinite(price) || !(buy >= 0) || !(sell >= 0) || !(buy + sell > 0)) continue;
    // Rows are whole steps: rounding first keeps float noise out of the grouping.
    const row = Math.floor(Math.round(price / step) / group);
    const last = cells[cells.length - 1];
    if (last && last.row === row) {
      last.buy += buy;
      last.sell += sell;
    } else
      cells.push({
        row,
        buy,
        sell,
        buyImbalance: false,
        sellImbalance: false,
        buyText: '',
        sellText: '',
      });
    delta += buy - sell;
    total += buy + sell;
  }
  if (!cells.length) return null;
  const low = cells[0]!.row;
  const high = cells[cells.length - 1]!.row;
  let poc = 0;
  for (let k = 0; k < cells.length; k++) {
    const c = cells[k]!;
    if (c.buy + c.sell > cells[poc]!.buy + cells[poc]!.sell) poc = k;
    c.buyText = footprintSize(c.buy);
    c.sellText = footprintSize(c.sell);
    if (!(ratio > 0)) continue;
    const below = cells[k - 1];
    const above = cells[k + 1];
    const soldBelow = below?.row === c.row - 1 ? below.sell : 0;
    const boughtAbove = above?.row === c.row + 1 ? above.buy : 0;
    c.buyImbalance = c.row > low && c.buy > 0 && c.buy >= ratio * soldBelow;
    c.sellImbalance = c.row < high && c.sell > 0 && c.sell >= ratio * boughtAbove;
  }
  return { cells, poc, delta, total };
}

interface CacheEntry {
  step: number;
  group: number;
  ratio: number;
  bar: FootprintBar | null;
}

/**
 * Keyed by a bar's row array, so a live tick (a new array for the running bar)
 * recomputes that bar only and dropped data is collected. Hosts must replace a
 * bar's array, not mutate it.
 */
const cache = new WeakMap<readonly FootprintRow[], CacheEntry>();

export function cachedFootprintBar(
  rows: readonly FootprintRow[],
  step: number,
  group: number,
  ratio: number,
): FootprintBar | null {
  const e = cache.get(rows);
  if (e && e.step === step && e.group === group && e.ratio === ratio) return e.bar;
  const bar = footprintBar(rows, step, group, ratio);
  cache.set(rows, { step, group, ratio, bar });
  return bar;
}

/** Smallest 1, 2, 5, 10, 20, 25, 50, 100, ... multiple of rows that is at least `minPx` tall. */
export function footprintGroup(rowPx: number, minPx: number): number {
  if (!(rowPx > 0)) return 1;
  for (let decade = 1; decade < 1e12; decade *= 10) {
    for (const m of decade >= 10 ? [1, 2, 2.5, 5] : [1, 2, 5]) {
      const group = decade * m;
      if (group * rowPx >= minPx) return group;
    }
  }
  return 1e12;
}

/** Wick and body strip that keeps the candle visible left of the cells, CSS px. */
const CANDLE_PX = 5;

export function drawFootprint(dc: StudyDrawContext, o: StudyFootprintMeta): void {
  const data = dc.footprint;
  if (!data || !(data.step > 0)) return;
  const { ctx, timeScale: ts, priceScale: ps, bars } = dc;
  const first = Math.max(0, Math.floor(ts.xToLogical(0)));
  const last = Math.min(bars.length - 1, Math.ceil(ts.xToLogical(dc.width)));
  const detail = footprintDetail(ts.barSpacing);
  const visible: [number, readonly FootprintRow[]][] = [];
  let top = -Infinity;
  for (let i = first; i <= last; i++) {
    const rows = data.bars.get(bars.time[i]!);
    if (!rows?.length) continue;
    visible.push([i, rows]);
    top = Math.max(top, rows[rows.length - 1]![0]);
  }
  if (!visible.length) return;
  // Measured at the highest row in view, where a log scale's rows are shortest.
  const rowPx = Math.abs(ps.priceToY(top + data.step) - ps.priceToY(top));
  const minPx = detail === 'numbers' ? FOOTPRINT_NUMBER_ROW_PX : FOOTPRINT_CELL_ROW_PX;
  const group = detail === 'marks' ? 1 : footprintGroup(rowPx, minPx);
  ctx.save();
  ctx.setLineDash([]);
  if (detail === 'numbers') {
    const size = Math.round(Math.min(11, dc.theme.fontSize) * dc.dpr);
    ctx.font = `${size}px ${dc.theme.numberFontFamily ?? dc.theme.fontFamily}`;
    ctx.textBaseline = 'middle';
  }
  for (const [i, rows] of visible) {
    const bar = cachedFootprintBar(rows, data.step, group, o.imbalance);
    if (!bar) continue;
    if (detail === 'marks') drawMark(dc, o, i, bar);
    else drawCells(dc, o, i, bar, data.step * group, detail);
  }
  ctx.restore();
}

/** Zoomed out: one triangle under the bar, pointing up for more buying, down for more selling. */
function drawMark(dc: StudyDrawContext, o: StudyFootprintMeta, i: number, bar: FootprintBar): void {
  const { ctx, dpr, timeScale: ts, priceScale: ps, bars } = dc;
  const below = Math.max(ps.priceToY(bars.low[i]!), ps.priceToY(bars.high[i]!));
  if (!(below >= 0 && below <= dc.height)) return;
  const x = ts.indexToX(i) * dpr;
  const half = (Math.min(8, Math.max(1, ts.barSpacing * 0.8)) / 2) * dpr;
  const y = (below + 4) * dpr;
  const up = bar.delta >= 0;
  ctx.fillStyle = o.colors[up ? 0 : 1] ?? '';
  ctx.beginPath();
  ctx.moveTo(x - half, up ? y + 2 * half : y);
  ctx.lineTo(x + half, up ? y + 2 * half : y);
  ctx.lineTo(x, up ? y : y + 2 * half);
  ctx.closePath();
  ctx.fill();
}

function drawCells(
  dc: StudyDrawContext,
  o: StudyFootprintMeta,
  i: number,
  bar: FootprintBar,
  size: number,
  detail: 'numbers' | 'cells',
): void {
  const { ctx, dpr, timeScale: ts, priceScale: ps, theme } = dc;
  const [buyColor = '', sellColor = '', pocColor = '', textColor = ''] = o.colors;
  const center = ts.indexToX(i);
  const slotLeft = Math.round((center - ts.barSpacing / 2) * dpr) + Math.round(dpr);
  const slotRight = Math.round((center + ts.barSpacing / 2) * dpr);
  const left = slotLeft + Math.round((CANDLE_PX + 1) * dpr);
  const width = slotRight - left;
  if (width <= 0) return;
  const mid = left + Math.round(width / 2);
  const line = Math.max(1, Math.round(dpr));
  const mark = Math.max(line, Math.round(2 * dpr));
  const height = dc.height * dpr;

  // The cells replace the candle body in this slot (drawn again at its left).
  ctx.globalAlpha = 1;
  const boxes: ([number, number] | null)[] = bar.cells.map((c) => {
    const a = ps.priceToY(c.row * size) * dpr;
    const b = ps.priceToY((c.row + 1) * size) * dpr;
    const y = Math.round(Math.min(a, b));
    const h = Math.max(1, Math.round(Math.max(a, b)) - y);
    return y < height && y + h > 0 ? [y, h] : null;
  });
  ctx.fillStyle = theme.background;
  for (const box of boxes) if (box) ctx.fillRect(slotLeft, box[0], slotRight - slotLeft, box[1]);
  drawCandle(dc, i, slotLeft);

  for (let k = 0; k < bar.cells.length; k++) {
    const box = boxes[k];
    if (!box) continue;
    const c = bar.cells[k]!;
    const [y, h] = box;
    const gap = h > 3 * line ? line : 0;
    const dominance = Math.abs(c.buy - c.sell) / (c.buy + c.sell);
    ctx.globalAlpha = 0.12 + 0.43 * dominance;
    ctx.fillStyle = c.buy >= c.sell ? buyColor : sellColor;
    ctx.fillRect(left, y, width, h - gap);
    ctx.globalAlpha = 1;
    // Position tells the side: sell imbalances left, buy imbalances right.
    if (c.sellImbalance) {
      ctx.fillStyle = sellColor;
      ctx.fillRect(left, y, mark, h - gap);
    }
    if (c.buyImbalance) {
      ctx.fillStyle = buyColor;
      ctx.fillRect(slotRight - mark, y, mark, h - gap);
    }
    if (k === bar.poc) {
      ctx.strokeStyle = pocColor;
      ctx.lineWidth = line;
      ctx.beginPath();
      ctx.rect(left + line / 2, y + line / 2, width - line, Math.max(1, h - gap - line));
      ctx.stroke();
    }
    // A log scale can make rows shorter than the group was chosen for.
    if (detail !== 'numbers' || h < (FOOTPRINT_NUMBER_ROW_PX - 2) * dpr) continue;
    const cy = y + (h - gap) / 2;
    const pad = mark + line;
    ctx.fillStyle = textColor || theme.text;
    if (o.display === 'bidAsk') {
      const room = Math.max(1, width / 2 - pad - line);
      ctx.textAlign = 'right';
      ctx.fillText(c.sellText, mid - 2 * line, cy, room);
      ctx.textAlign = 'left';
      ctx.fillText(c.buyText, mid + 2 * line, cy, room);
      ctx.globalAlpha = 0.35;
      ctx.fillRect(mid, y + gap, line, Math.max(1, h - 3 * gap));
      ctx.globalAlpha = 1;
    } else {
      const d = c.buy - c.sell;
      const text =
        o.display === 'delta'
          ? `${d > 0 ? '+' : ''}${footprintSize(d)}`
          : footprintSize(c.buy + c.sell);
      ctx.textAlign = 'center';
      ctx.fillText(text, mid, cy, Math.max(1, width - 2 * pad));
    }
  }
  ctx.globalAlpha = 1;
}

function drawCandle(dc: StudyDrawContext, i: number, x: number): void {
  const { ctx, dpr, priceScale: ps, bars, theme } = dc;
  const open = bars.open[i]!;
  const close = bars.close[i]!;
  const y = (p: number) => Math.round(ps.priceToY(p) * dpr);
  const w = Math.round(CANDLE_PX * dpr);
  const wick = Math.max(1, Math.floor(dpr));
  const up = close >= open;
  const hi = y(bars.high[i]!);
  const lo = y(bars.low[i]!);
  ctx.fillStyle = up ? theme.wickUp : theme.wickDown;
  ctx.fillRect(x + ((w - wick) >> 1), Math.min(hi, lo), wick, Math.max(1, Math.abs(lo - hi)));
  const a = y(open);
  const b = y(close);
  ctx.fillStyle = up ? theme.up : theme.down;
  ctx.fillRect(x, Math.min(a, b), w, Math.max(1, Math.abs(b - a)));
}
