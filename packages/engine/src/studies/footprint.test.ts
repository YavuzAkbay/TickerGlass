import { describe, expect, it } from 'vitest';
import type { OhlcvSource } from '../chart-types';
import { DARK_THEME } from '../options';
import { PriceScale, type PriceScaleMode } from '../scale/price-scale';
import { TimeScale } from '../scale/time-scale';
import {
  cachedFootprintBar,
  footprintBar,
  footprintDetail,
  footprintGroup,
  footprintSize,
  type FootprintData,
  type FootprintRow,
} from './footprint';
import { hitTestStudy } from './hit';
import { drawStudy, type StudyDrawContext } from './render';
import { Study, studyValueRange } from './study';
import { StudySeries, type StudyHost } from './study-series';
import type { StudyFootprintMeta, StudySpec } from './types';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
  alpha: number;
}

/** Records what the footprint paints (device px). */
class RecCtx {
  fillStyle = '';
  strokeStyle = '';
  globalAlpha = 1;
  lineWidth = 1;
  font = '';
  textAlign = 'start';
  textBaseline = 'alphabetic';
  rects: Rect[] = [];
  texts: { text: string; x: number; y: number; align: string; fill: string }[] = [];
  strokes: { color: string; rect: number[] }[] = [];
  /** Filled paths as point lists (the zoomed-out marks). */
  paths: { fill: string; points: [number, number][] }[] = [];
  private points: [number, number][] = [];
  private box: number[] = [];
  save(): void {}
  restore(): void {}
  setLineDash(): void {}
  beginPath(): void {
    this.points = [];
  }
  closePath(): void {}
  moveTo(x: number, y: number): void {
    this.points.push([x, y]);
  }
  lineTo(x: number, y: number): void {
    this.points.push([x, y]);
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.box = [x, y, w, h];
  }
  fill(): void {
    this.paths.push({ fill: this.fillStyle, points: this.points });
  }
  stroke(): void {
    this.strokes.push({ color: this.strokeStyle, rect: this.box });
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.rects.push({ x, y, w, h, fill: this.fillStyle, alpha: this.globalAlpha });
  }
  fillText(text: string, x: number, y: number): void {
    this.texts.push({ text, x, y, align: this.textAlign, fill: this.fillStyle });
  }
}

const meta = (extra: Partial<StudyFootprintMeta> = {}): StudyFootprintMeta => ({
  type: 'footprint',
  id: 'fp',
  title: 'Footprint',
  visible: true,
  display: 'bidAsk',
  imbalance: 3,
  colors: ['#buy', '#sell', '#poc', ''],
  ...extra,
});

const spec = (o: StudyFootprintMeta): StudySpec => ({
  id: 's',
  title: 'Footprint',
  target: { paneId: 'main' },
  outputs: [o],
  format: 'inherit',
  precision: 2,
  scaleRange: null,
  priceScale: 'pane',
  visible: true,
});

/** Bar i opens at 101, closes at 103 and spans 100..104; time i * 60. */
function barsOf(n: number): OhlcvSource {
  const col = (v: number) => new Float64Array(n).fill(v);
  return {
    time: Float64Array.from({ length: n }, (_, i) => i * 60),
    open: col(101),
    high: col(104),
    low: col(100),
    close: col(103),
    volume: col(1),
    length: n,
  };
}

const ROWS: FootprintRow[] = [
  [100, 2, 1],
  [101, 30, 4],
  [102, 1, 9],
  [103, 5, 1],
];

const data = (bars: [number, FootprintRow[]][], step = 1): FootprintData => ({
  step,
  bars: new Map(bars),
});

/** 400 x 400 px pane over prices 90..110 (20 px per unit), 3 bars. */
function setup(barSpacing: number, footprint: FootprintData | null, mode?: PriceScaleMode) {
  const n = 3;
  const ts = new TimeScale();
  ts.width = 400;
  ts.barSpacing = barSpacing;
  ts.rightOffset = 0;
  ts.baseIndex = n - 1;
  const ps = new PriceScale();
  ps.height = 400;
  ps.marginTop = 0;
  ps.marginBottom = 0;
  if (mode) ps.mode = mode;
  ps.setBase(100);
  ps.setAutoRange(90, 110);
  const ctx = new RecCtx();
  const dc: StudyDrawContext = {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    dpr: 1,
    width: 400,
    height: 400,
    timeScale: ts,
    priceScale: ps,
    theme: DARK_THEME,
    bars: barsOf(n),
    limit: n,
    pFrom: -1,
    pTo: n + 1,
    footprint,
  };
  return { ctx, dc, ts, ps };
}

const draw = (dc: StudyDrawContext, o = meta()) => drawStudy(dc, new Study(spec(o), 'main'));

/** Tinted cells (translucent rects in buy / sell colour). */
const cells = (ctx: RecCtx) =>
  ctx.rects.filter((r) => r.alpha < 1 && (r.fill === '#buy' || r.fill === '#sell'));

describe('footprintSize', () => {
  it('stays short from dust to millions', () => {
    const values = [0, 0.0001, 0.012, 0.5, 1, 1.234, 12.34, 123.4, 999.6, 1234, 2_500_000, -0.25];
    expect(values.map(footprintSize)).toEqual([
      '0',
      '<.001',
      '.012',
      '.5',
      '1',
      '1.23',
      '12.3',
      '123',
      '1K',
      '1.23K',
      '2.5M',
      '-.25',
    ]);
  });
});

describe('footprintBar', () => {
  it('finds the busiest price, the totals and diagonal imbalances', () => {
    const bar = footprintBar(ROWS, 1, 1, 3)!;
    expect(bar.poc).toBe(1);
    expect([bar.total, bar.delta]).toEqual([53, 23]);
    // Buy at 101 (30) against sell at 100 (1); buy at 103 (5) against sell at 102 (9): no.
    expect(bar.cells.map((c) => c.buyImbalance)).toEqual([false, true, false, false]);
    // Sell at 102 (9) against buy at 103 (5): no; at 101 (4) against buy at 102 (1): yes.
    expect(bar.cells.map((c) => c.sellImbalance)).toEqual([false, true, false, false]);
    expect(footprintBar(ROWS, 1, 1, 0)!.cells.some((c) => c.buyImbalance || c.sellImbalance)).toBe(
      false,
    );
  });

  it('compares against zero across a gap inside the bar, never outside it', () => {
    const bar = footprintBar(
      [
        [100, 1, 1],
        [105, 1, 1],
      ],
      1,
      1,
      3,
    )!;
    expect(bar.cells.map((c) => [c.buyImbalance, c.sellImbalance])).toEqual([
      [false, true],
      [true, false],
    ]);
  });

  it('merges rows into larger price groups aligned to the price', () => {
    const bar = footprintBar(ROWS, 1, 2, 3)!;
    expect(bar.cells.map((c) => [c.row * 2, c.buy, c.sell])).toEqual([
      [100, 32, 5],
      [102, 6, 10],
    ]);
    // Float steps: 0.3 / 0.1 is 2.999..., still row 3.
    expect(footprintBar([[0.3, 1, 0]], 0.1, 1, 3)!.cells[0]!.row).toBe(3);
  });

  it('is null without volume', () => {
    expect(footprintBar([], 1, 1, 3)).toBeNull();
    expect(footprintBar([[100, 0, 0]], 1, 1, 3)).toBeNull();
    expect(footprintBar([[100, NaN, 1]], 1, 1, 3)).toBeNull();
  });

  it('caches by the row array, group and ratio', () => {
    const rows: FootprintRow[] = [...ROWS];
    const a = cachedFootprintBar(rows, 1, 1, 3);
    expect(cachedFootprintBar(rows, 1, 1, 3)).toBe(a);
    expect(cachedFootprintBar(rows, 1, 2, 3)).not.toBe(a);
    expect(cachedFootprintBar([...ROWS], 1, 1, 3)).not.toBe(a);
  });
});

describe('levels of detail', () => {
  it('chooses by slot width and merges rows until readable', () => {
    expect([60, 44, 43, 12, 11].map(footprintDetail)).toEqual([
      'numbers',
      'numbers',
      'cells',
      'cells',
      'marks',
    ]);
    expect(footprintGroup(20, 11)).toBe(1);
    expect(footprintGroup(3, 11)).toBe(5);
    expect(footprintGroup(1, 11)).toBe(20);
    expect(footprintGroup(0.5, 11)).toBe(25);
    expect(footprintGroup(0, 11)).toBe(1);
  });
});

describe('footprint drawing', () => {
  const one = () => data([[120, ROWS]]);

  it('draws sell left and buy right of each price row in wide slots', () => {
    const { ctx, dc, ts, ps } = setup(60, one());
    draw(dc);
    const x = ts.indexToX(2);
    expect(ctx.texts.map((t) => t.text)).toEqual(['1', '2', '4', '30', '9', '1', '1', '5']);
    for (let k = 0; k < 8; k += 2) {
      expect(ctx.texts[k]!.align).toBe('right');
      expect(ctx.texts[k + 1]!.align).toBe('left');
      expect(ctx.texts[k]!.x).toBeLessThan(ctx.texts[k + 1]!.x);
      // Inside the row [price, price + 1].
      expect(ctx.texts[k]!.y).toBeGreaterThan(ps.priceToY(101 + k / 2));
      expect(ctx.texts[k]!.y).toBeLessThan(ps.priceToY(100 + k / 2));
      expect(ctx.texts[k]!.fill).toBe(DARK_THEME.text);
    }
    const tinted = cells(ctx);
    expect(tinted.map((r) => r.fill)).toEqual(['#buy', '#buy', '#sell', '#buy']);
    // Stronger dominance, stronger tint.
    expect(tinted[1]!.alpha).toBeGreaterThan(tinted[0]!.alpha);
    for (const r of tinted) {
      expect(r.x).toBeGreaterThan(x - 30);
      expect(r.x + r.w).toBeLessThanOrEqual(Math.round(x + 30));
    }
    // The busiest price (101) is outlined.
    expect(ctx.strokes).toHaveLength(1);
    expect(ctx.strokes[0]!.color).toBe('#poc');
    expect(ctx.strokes[0]!.rect[1]).toBeCloseTo(ps.priceToY(102) + 0.5, 0);
    // Imbalances of row 101: a solid bar on each side.
    const marks = ctx.rects.filter((r) => r.alpha === 1 && r.w === 2 && /#(buy|sell)/.test(r.fill));
    expect(marks.map((r) => r.fill).sort()).toEqual(['#buy', '#sell']);
  });

  it('keeps the candle visible left of the cells', () => {
    const { ctx, dc, ts } = setup(60, one());
    draw(dc);
    const slotLeft = Math.round(ts.indexToX(2) - 30) + 1;
    const body = ctx.rects.find((r) => r.fill === DARK_THEME.up && r.w === 5)!;
    expect(body.x).toBe(slotLeft);
    expect(cells(ctx).every((r) => r.x >= body.x + body.w)).toBe(true);
  });

  it('shows one number per row for delta and total', () => {
    const d = setup(60, one());
    draw(d.dc, meta({ display: 'delta' }));
    expect(d.ctx.texts.map((t) => t.text)).toEqual(['+1', '+26', '-8', '+4']);
    const t = setup(60, one());
    draw(t.dc, meta({ display: 'total', colors: ['#buy', '#sell', '#poc', '#text'] }));
    expect(t.ctx.texts.map((x) => x.text)).toEqual(['3', '34', '10', '6']);
    expect(t.ctx.texts[0]!.fill).toBe('#text');
  });

  it('draws cells without numbers in medium slots', () => {
    const { ctx, dc } = setup(20, one());
    draw(dc);
    expect(ctx.texts).toEqual([]);
    expect(cells(ctx)).toHaveLength(4);
  });

  it('draws one delta mark per bar in narrow slots, its direction showing the sign', () => {
    const { ctx, dc, ps } = setup(
      8,
      data([
        [60, [[100, 1, 5]]],
        [120, ROWS],
      ]),
    );
    draw(dc);
    expect(cells(ctx)).toEqual([]);
    expect(ctx.rects).toEqual([]);
    expect(ctx.paths.map((p) => p.fill)).toEqual(['#sell', '#buy']);
    const [down, up] = ctx.paths;
    // The apex is below the base for selling and above it for buying, under the low.
    expect(down!.points[2]![1]).toBeGreaterThan(down!.points[0]![1]);
    expect(up!.points[2]![1]).toBeLessThan(up!.points[0]![1]);
    expect(Math.min(...up!.points.map((p) => p[1]))).toBeGreaterThan(ps.priceToY(100));
  });

  it('merges rows instead of overlapping numbers when zoomed out', () => {
    // 0.1 steps are 2 px here: rows of 1 price unit are needed for text.
    const rows: FootprintRow[] = Array.from({ length: 40 }, (_, i) => [100 + i * 0.1, 1, 1]);
    const { ctx, dc } = setup(60, data([[120, rows]], 0.1));
    draw(dc, meta({ display: 'total' }));
    expect(ctx.texts.map((t) => t.text)).toEqual(['20', '20', '20', '20']);
    const ys = ctx.texts.map((t) => t.y).sort((a, b) => a - b);
    for (let k = 1; k < ys.length; k++) expect(ys[k]! - ys[k - 1]!).toBeGreaterThanOrEqual(11);
  });

  it('draws only visible bars that have data', () => {
    const { ctx, dc, ts } = setup(
      60,
      data([
        [120, ROWS],
        [6000, ROWS],
      ]),
    );
    ts.width = 400;
    draw(dc);
    expect(cells(ctx)).toHaveLength(4);
    const none = setup(60, data([[999, ROWS]]));
    draw(none.dc);
    expect(none.ctx.rects).toEqual([]);
    const scrolled = setup(60, data([[0, ROWS]]));
    scrolled.ts.rightOffset = 20;
    draw(scrolled.dc);
    expect(scrolled.ctx.rects).toEqual([]);
  });

  it('draws nothing without data (brick charts give none) or when hidden', () => {
    const empty = setup(60, null);
    draw(empty.dc);
    expect(empty.ctx.rects).toEqual([]);
    const hidden = setup(60, one());
    draw(hidden.dc, meta({ visible: false }));
    expect(hidden.ctx.rects).toEqual([]);
  });

  it.each(['linear', 'log', 'percent', 'indexed'] as const)('follows the %s scale', (mode) => {
    const { ctx, dc, ps } = setup(20, one(), mode);
    draw(dc);
    const tinted = cells(ctx);
    expect(tinted).toHaveLength(4);
    expect(tinted[0]!.y).toBe(Math.round(ps.priceToY(101)));
  });

  it('follows an inverted scale', () => {
    const { ctx, dc, ps } = setup(20, one());
    ps.invert = true;
    draw(dc);
    const tinted = cells(ctx);
    expect(tinted[0]!.y).toBe(Math.round(ps.priceToY(100)));
    expect(tinted[3]!.y).toBeGreaterThan(tinted[0]!.y);
  });

  it('is not part of autoscale, legends or hit testing', () => {
    const { dc } = setup(60, one());
    const study = new Study(spec(meta()), 'main');
    study.setData({ revision: 1, length: 3, values: {}, colors: {} });
    expect(studyValueRange(study, 0, 2, 3)).toBeNull();
    expect(study.legendValues(2, 1, 2)).toEqual([]);
    expect(hitTestStudy(dc, study, 300, 200)).toBeNull();
    expect(study.patch({ revision: 1, from: 2, length: 4, values: {}, colors: {} }, 1)).toBe(true);
    expect(study.values).toEqual({});
    study.setStyle('fp', { colors: ['#new'] });
    expect((study.output('fp') as StudyFootprintMeta).colors).toEqual([
      '#new',
      '#sell',
      '#poc',
      '',
    ]);
  });

  it('draws through the series even before the study has values', () => {
    const { ctx, dc, ts, ps } = setup(60, one());
    const host: StudyHost = {
      store: dc.bars,
      timeScale: ts,
      seriesRevision: 4,
      theme: DARK_THEME,
      footprint: dc.footprint ?? null,
      compareReference: () => null,
      logicalOfTime: () => NaN,
    };
    const series = new StudySeries(new Study(spec(meta()), 'main'), host);
    series.draw({
      ctx: dc.ctx,
      dpr: 1,
      width: 400,
      height: 400,
      timeScale: ts,
      priceScale: ps,
      theme: DARK_THEME,
      from: 0,
      to: 2,
    });
    expect(cells(ctx)).toHaveLength(4);
  });
});
