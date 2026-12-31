// Resting order sizes of the live book as horizontal bars at the right edge of
// the main pane, on their own canvas between the grid and the candles.
import type { ChartTheme } from '../options';
import type { PriceScale } from '../scale/price-scale';

export interface DepthLevel {
  /** Lower edge of the price row. */
  price: number;
  size: number;
  side: 'bid' | 'ask';
  /** Every exchange of the total reaches this price; other rows are dimmed. */
  full: boolean;
  /** Short text at the outer end of the bar, which is then drawn stronger. */
  label?: string;
}

/** `chart.setDepth` argument: rows of `step` price units. */
export interface DepthData {
  step: number;
  levels: readonly DepthLevel[];
}

/** Longest bar as a part of the pane width. */
export const DEPTH_MAX_WIDTH = 0.18;
export const DEPTH_ALPHA = 0.3;
export const DEPTH_ALPHA_PARTIAL = 0.12;
export const DEPTH_ALPHA_LABELLED = 0.65;
/** No label above this line (CSS px from the chart top): the toolbars float there. */
export const DEPTH_LABEL_TOP = 60;

export interface DepthContext {
  /** Device pixels (identity transform). */
  ctx: CanvasRenderingContext2D;
  dpr: number;
  /** Pane size, CSS px. */
  width: number;
  height: number;
  priceScale: Pick<PriceScale, 'priceToY'>;
  theme: ChartTheme;
}

interface Bar {
  level: DepthLevel;
  top: number;
  h: number;
}

/** The rows inside the pane and the largest size among them. */
function barsInView(
  ps: DepthContext['priceScale'],
  height: number,
  data: DepthData,
): { shown: Bar[]; max: number } {
  const shown: Bar[] = [];
  let max = 0;
  for (const level of data.levels) {
    if (!(level.size > 0) || !Number.isFinite(level.size)) continue;
    const a = ps.priceToY(level.price);
    const b = data.step > 0 ? ps.priceToY(level.price + data.step) : a;
    const top = Math.min(a, b);
    const h = Math.abs(b - a);
    // Culled to the pane (NaN fails both tests).
    if (!(top < height && top + h >= 0)) continue;
    shown.push({ level, top, h });
    if (level.size > max) max = level.size;
  }
  return { shown, max };
}

/** Bars grow left from the right edge; the largest size in view gets the full length. */
export function drawDepth(dc: DepthContext, data: DepthData): void {
  const { ctx, dpr, priceScale: ps, height } = dc;
  const { shown, max } = barsInView(ps, height, data);
  if (!(max > 0)) return;
  const right = Math.round(dc.width * dpr);
  const longest = dc.width * DEPTH_MAX_WIDTH * dpr;
  for (const { level, top, h } of shown) {
    const y = Math.round(top * dpr);
    let px = Math.max(1, Math.round((top + h) * dpr) - y);
    // A hairline between neighbouring rows once they are tall enough to spare it.
    if (px >= 3) px -= Math.max(1, Math.floor(dpr));
    const w = Math.max(1, Math.round((level.size / max) * longest));
    ctx.fillStyle = level.side === 'bid' ? dc.theme.up : dc.theme.down;
    ctx.globalAlpha = level.label
      ? DEPTH_ALPHA_LABELLED
      : level.full
        ? DEPTH_ALPHA
        : DEPTH_ALPHA_PARTIAL;
    ctx.fillRect(right - w, y, w, px);
  }
  ctx.globalAlpha = 1;
}

export interface DepthLabelContext {
  /** CSS pixels, above the candles. */
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  /** Top of the pane in the chart, CSS px. */
  paneTop: number;
  priceScale: Pick<PriceScale, 'priceToY'>;
  theme: ChartTheme;
}

/**
 * The labels of `data`, each just left of its bar on a backing of the chart's background.
 * A label that would cover a larger one, or sit under the top toolbars, is left out.
 */
export function drawDepthLabels(dc: DepthLabelContext, data: DepthData): void {
  if (!data.levels.some((l) => l.label)) return;
  const { ctx, theme } = dc;
  const { shown, max } = barsInView(dc.priceScale, dc.height, data);
  if (!(max > 0)) return;
  const size = Math.min(11, theme.fontSize);
  const boxHeight = size + 4;
  const taken: number[] = [];
  ctx.save();
  ctx.font = `${size}px ${theme.numberFontFamily ?? theme.fontFamily}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const { level, top, h } of [...shown].sort((a, b) => b.level.size - a.level.size)) {
    if (!level.label) continue;
    const y = Math.round(top + h / 2);
    if (dc.paneTop + y - boxHeight / 2 < DEPTH_LABEL_TOP || y + boxHeight / 2 > dc.height) continue;
    if (taken.some((other) => Math.abs(other - y) < boxHeight)) continue;
    taken.push(y);
    const end = Math.round(dc.width - (level.size / max) * dc.width * DEPTH_MAX_WIDTH) - 2;
    const width = Math.ceil(ctx.measureText(level.label).width) + 8;
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = theme.background;
    ctx.fillRect(end - width, y - boxHeight / 2, width, boxHeight);
    ctx.globalAlpha = 1;
    ctx.fillStyle = level.side === 'bid' ? theme.up : theme.down;
    ctx.fillText(level.label, end - 4, y);
  }
  ctx.restore();
}
