// Data for the picker's preview: one indicator computed on a window of bars, laid out
// as SVG geometry. Pure (no DOM, no stores).
import {
  IndicatorRuntime,
  NO_COLOR,
  externalSymbols,
  isUserScriptType,
  resolveOutputs,
  usesFundamentals,
  usesOptions,
  usesOrderFlow,
  type AnyIndicatorDefinition,
  type BarArrays,
  type IndicatorResult,
  type InputValueMap,
  type OutputStyleOverrides,
  type ResolvedOutput,
  type RuntimeContext,
} from '@tickerglass/indicators';
import { resolveTimeframe } from './model';

export const PREVIEW_WIDTH = 288;
export const PREVIEW_HEIGHT = 168;
/** Bars drawn; the indicator is computed on up to PREVIEW_HISTORY so it is warmed up. */
const PREVIEW_BARS = 72;
export const PREVIEW_HISTORY = 600;

const PAD = 4;
const PANE_GAP = 8;
/** Price panel share of the height when the indicator has its own pane. */
const PRICE_SHARE = 0.46;

export interface Candle {
  x: number;
  up: boolean;
  high: number;
  low: number;
  top: number;
  height: number;
}

export type Mark =
  | {
      type: 'path';
      d: string;
      color: string;
      width: number;
      dash?: string | undefined;
      opacity?: number;
    }
  | { type: 'area'; d: string; color: string }
  | { type: 'rect'; x: number; y: number; width: number; height: number; color: string }
  | { type: 'dot'; x: number; y: number; r: number; color: string };

export interface PreviewModel {
  candles: Candle[];
  candleWidth: number;
  /** y of the line between the price panel and the indicator's pane; null for overlays. */
  divider: number | null;
  /** Height of the panel the indicator draws in, for clipping. */
  clip: { y: number; height: number };
  marks: Mark[];
}

export type PreviewResult = { model: PreviewModel } | { unavailable: string };

export interface PreviewRequest {
  def: AnyIndicatorDefinition;
  inputs: InputValueMap;
  styles?: OutputStyleOverrides;
  bars: BarArrays;
  context?: RuntimeContext;
  /** Chart interval, so a timeframe input that matches it needs no other series. */
  interval?: string;
}

type Scale = (v: number) => number;

function scale(min: number, max: number, top: number, height: number): Scale {
  const span = max - min || 1;
  return (v) => top + PAD + (1 - (v - min) / span) * (height - PAD * 2);
}

const round = (v: number) => Math.round(v * 10) / 10;

const DASH: Record<string, string | undefined> = { dashed: '4 3', dotted: '1 3' };

/** Why this indicator cannot be previewed from the chart's bars alone, or null. */
export function previewBlocker(def: AnyIndicatorDefinition, inputs: InputValueMap): string | null {
  // User scripts only ever run in their sandbox.
  if (isUserScriptType(def.id)) return 'No preview for your own scripts. Add it to see it run.';
  if (usesFundamentals(def, inputs)) return 'Drawn from financial statements once it is added.';
  if (usesOptions(def, inputs)) return 'Drawn from listed options once it is added.';
  if (usesOrderFlow(def, inputs) || def.outputs.some((o) => o.type === 'footprint'))
    return 'Drawn from order flow data once it is added.';
  if (externalSymbols(def, inputs).length) return 'Compares a second symbol once it is added.';
  if (def.outputs.every((o) => o.type === 'volumeProfile' || o.type === 'cone'))
    return 'Drawn on the chart from the bars in view.';
  return null;
}

function compute(req: PreviewRequest): IndicatorResult | null {
  const { context, interval } = req;
  const runtime = new IndicatorRuntime({
    ...(context ? { context } : {}),
    ...(interval ? { resolveTimeframe: (tf: string) => resolveTimeframe(tf, interval) } : {}),
  });
  runtime.setBars(req.bars);
  runtime.add({ id: 'preview', type: req.def.id, inputs: req.inputs });
  return runtime.result('preview');
}

export function buildPreview(req: PreviewRequest): PreviewResult {
  const blocker = previewBlocker(req.def, req.inputs);
  if (blocker) return { unavailable: blocker };
  const total = req.bars.time.length;
  if (total < 2) return { unavailable: 'The chart has no bars to preview on yet.' };

  let result: IndicatorResult | null;
  let outputs: ResolvedOutput[];
  try {
    result = compute(req);
    outputs = resolveOutputs(req.def, req.inputs, req.styles);
  } catch {
    return { unavailable: 'This indicator cannot be previewed.' };
  }
  if (!result || result.status.state !== 'ok')
    return { unavailable: 'Needs data from another timeframe. Add it to see it.' };

  const count = Math.min(total, PREVIEW_BARS);
  const first = total - count;
  const step = PREVIEW_WIDTH / count;
  const x = (i: number) => round((i + 0.5) * step);

  // Values of a bar-indexed output at window slot `i`, honouring its draw offset.
  const series = (id: string, offset = 0): number[] => {
    const values = result.values[id];
    return Array.from({ length: count }, (_, i) => values?.[first + i - offset] ?? NaN);
  };
  const colorOf = (o: { id: string; colors: string[] }, i: number, offset = 0): string | null => {
    const k = result.colors[o.id]?.[first + i - offset] ?? 0;
    return k === NO_COLOR ? null : (o.colors[k] ?? o.colors[0] ?? null);
  };

  const shown = outputs.filter((o) => o.visible);
  const lines = new Map<string, number[]>();
  for (const o of shown) {
    if (o.type === 'plot') lines.set(o.id, series(o.id, o.offset));
    else if (o.type === 'hline') lines.set(o.id, new Array<number>(count).fill(o.value));
  }

  const windowOf = (col: ArrayLike<number>) =>
    Array.from({ length: count }, (_, i) => col[first + i]!);
  const open = windowOf(req.bars.open);
  const high = windowOf(req.bars.high);
  const low = windowOf(req.bars.low);
  const close = windowOf(req.bars.close);
  let priceMin = Math.min(...low);
  let priceMax = Math.max(...high);

  const overlay = req.def.overlay;
  const priceHeight = overlay ? PREVIEW_HEIGHT : Math.round(PREVIEW_HEIGHT * PRICE_SHARE);
  const paneTop = overlay ? 0 : priceHeight + PANE_GAP;
  const paneHeight = PREVIEW_HEIGHT - paneTop;

  const drawn = [...lines.values()].flat().filter(Number.isFinite);
  // Markers and backgrounds may rightly be absent from a quiet window.
  const sparse = shown.some((o) => o.type === 'shape' || o.type === 'bgcolor');
  if (!drawn.length && !sparse)
    return { unavailable: 'Not enough bars on this chart to preview it.' };

  if (overlay && drawn.length) {
    // Far-off levels (pivots, long averages) must not squash the candles flat.
    const reach = (priceMax - priceMin) * 0.35;
    const min = Math.min(...drawn);
    const max = Math.max(...drawn);
    priceMin = Math.max(Math.min(priceMin, min), priceMin - reach);
    priceMax = Math.min(Math.max(priceMax, max), priceMax + reach);
  }
  const priceY = scale(priceMin, priceMax, 0, priceHeight);

  let paneY = priceY;
  if (!overlay) {
    let min = req.def.scaleRange?.min;
    let max = req.def.scaleRange?.max;
    if (min === undefined || max === undefined) {
      const bases = shown.flatMap((o) =>
        o.type === 'plot' && (o.kind === 'histogram' || o.kind === 'columns') && o.base !== null
          ? [o.base]
          : [],
      );
      const all = [...drawn, ...bases];
      min = all.length ? Math.min(...all) : 0;
      max = all.length ? Math.max(...all) : 1;
    }
    paneY = scale(min, max, paneTop, paneHeight);
  }

  const candleWidth = round(Math.max(1, step * 0.62));
  const candles: Candle[] = close.map((c, i) => {
    const o = open[i]!;
    const top = priceY(Math.max(o, c));
    return {
      x: x(i),
      up: c >= o,
      high: round(priceY(high[i]!)),
      low: round(priceY(low[i]!)),
      top: round(top),
      height: round(Math.max(1, priceY(Math.min(o, c)) - top)),
    };
  });

  const marks: Mark[] = [];
  for (const o of shown) {
    if (o.type === 'fill') {
      const a = lines.get(o.between[0]);
      const b = lines.get(o.between[1]);
      if (!a || !b) continue;
      let run: number[] = [];
      let color: string | null = null;
      const flush = () => {
        if (run.length > 1 && color) {
          const upper = run.map((i) => `${x(i)},${round(paneY(a[i]!))}`);
          const lower = run.map((i) => `${x(i)},${round(paneY(b[i]!))}`).reverse();
          marks.push({ type: 'area', d: `M${[...upper, ...lower].join('L')}Z`, color });
        }
        run = [];
      };
      for (let i = 0; i < count; i++) {
        const next = Number.isFinite(a[i]) && Number.isFinite(b[i]) ? colorOf(o, i) : null;
        if (next !== color) {
          // Keep the segments touching where the colour changes.
          const joined = next !== null && run.length > 0;
          if (joined) run.push(i);
          flush();
          color = next;
        }
        if (next !== null) run.push(i);
      }
      flush();
    } else if (o.type === 'bgcolor') {
      for (let i = 0; i < count; i++) {
        if (!Number.isFinite(result.values[o.id]?.[first + i - o.offset] ?? NaN)) continue;
        const color = colorOf(o, i, o.offset);
        if (color)
          marks.push({
            type: 'rect',
            x: round(i * step),
            y: paneTop,
            width: round(step),
            height: paneHeight,
            color,
          });
      }
    } else if (o.type === 'hline') {
      const y = round(paneY(o.value));
      marks.push({
        type: 'path',
        d: `M0,${y}H${PREVIEW_WIDTH}`,
        color: o.color,
        width: 1,
        dash: DASH[o.lineStyle],
        opacity: 0.7,
      });
    } else if (o.type === 'plot') {
      const values = lines.get(o.id)!;
      if (o.kind === 'histogram' || o.kind === 'columns') {
        const base = o.base === null ? paneTop + paneHeight : paneY(o.base);
        const width = round(Math.max(1, step * (o.kind === 'columns' ? 0.7 : 0.45)));
        values.forEach((v, i) => {
          const color = Number.isFinite(v) ? colorOf(o, i, o.offset) : null;
          if (!color) return;
          const y = paneY(v);
          marks.push({
            type: 'rect',
            x: round(x(i) - width / 2),
            y: round(Math.min(y, base)),
            width,
            height: round(Math.max(1, Math.abs(base - y))),
            color,
          });
        });
      } else if (o.kind === 'circles' || o.kind === 'cross') {
        values.forEach((v, i) => {
          const color = Number.isFinite(v) ? colorOf(o, i, o.offset) : null;
          if (color) marks.push({ type: 'dot', x: x(i), y: round(paneY(v)), r: 1.4, color });
        });
      } else {
        // One path per colour; each segment takes the colour of its end bar.
        const paths = new Map<string, string>();
        let prev: { point: string; y: number; i: number } | null = null;
        let last: string | null = null;
        values.forEach((v, i) => {
          if (!Number.isFinite(v)) return;
          const y = round(paneY(v));
          const point = `${x(i)},${y}`;
          const color = colorOf(o, i, o.offset);
          if (color && prev && (o.connectGaps || prev.i === i - 1)) {
            const head = last === color ? '' : `M${prev.point}`;
            const body = o.kind === 'step' ? `H${x(i)}V${y}` : `L${point}`;
            paths.set(color, (paths.get(color) ?? '') + head + body);
            last = color;
          } else last = null;
          prev = { point, y, i };
        });
        for (const [color, d] of paths)
          marks.push({
            type: 'path',
            d,
            color,
            width: Math.min(2, Math.max(1.2, o.lineWidth)),
            dash: DASH[o.lineStyle],
          });
      }
    } else if (o.type === 'shape') {
      for (let i = 0; i < count; i++) {
        const v = result.values[o.id]?.[first + i - o.offset] ?? NaN;
        const color = Number.isFinite(v) ? colorOf(o, i, o.offset) : null;
        if (!color) continue;
        const y =
          o.location === 'aboveBar'
            ? priceY(high[i]!) - 5
            : o.location === 'belowBar'
              ? priceY(low[i]!) + 5
              : o.location === 'top'
                ? paneTop + PAD
                : o.location === 'bottom'
                  ? paneTop + paneHeight - PAD
                  : paneY(v);
        marks.push({ type: 'dot', x: x(i), y: round(y), r: 2.2, color });
      }
    }
  }

  return {
    model: {
      candles,
      candleWidth,
      divider: overlay ? null : priceHeight + PANE_GAP / 2,
      clip: { y: paneTop, height: paneHeight },
      marks,
    },
  };
}
