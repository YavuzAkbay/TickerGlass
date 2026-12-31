import { describe, expect, it } from 'vitest';
import { DARK_THEME } from '../options';
import { PriceScale, type PriceScaleMode } from '../scale/price-scale';
import {
  DEPTH_ALPHA,
  DEPTH_ALPHA_LABELLED,
  DEPTH_ALPHA_PARTIAL,
  drawDepth,
  drawDepthLabels,
  type DepthData,
  type DepthLevel,
} from './depth';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
  alpha: number;
}

/** 400 x 400 px pane over prices 90..110 (20 px per unit). */
function draw(data: DepthData, mode?: PriceScaleMode, invert = false, dpr = 1) {
  const ps = new PriceScale();
  ps.height = 400;
  ps.marginTop = 0;
  ps.marginBottom = 0;
  if (mode) ps.mode = mode;
  ps.invert = invert;
  ps.setBase(100);
  ps.setAutoRange(90, 110);
  const rects: Rect[] = [];
  const ctx = {
    fillStyle: '',
    globalAlpha: 1,
    fillRect(x: number, y: number, w: number, h: number) {
      rects.push({ x, y, w, h, fill: this.fillStyle, alpha: this.globalAlpha });
    },
  };
  drawDepth(
    {
      ctx: ctx as unknown as CanvasRenderingContext2D,
      dpr,
      width: 400,
      height: 400,
      priceScale: ps,
      theme: DARK_THEME,
    },
    data,
  );
  expect(ctx.globalAlpha).toBe(1);
  return { rects, ps };
}

const level = (price: number, size: number, extra: Partial<DepthLevel> = {}): DepthLevel => ({
  price,
  size,
  side: 'bid',
  full: true,
  ...extra,
});

const BOOK: DepthData = {
  step: 1,
  levels: [level(98, 10), level(99, 5), level(101, 20, { side: 'ask', full: false })],
};

describe('drawDepth', () => {
  it('grows bars left from the right edge, the largest 18% of the width', () => {
    const { rects } = draw(BOOK);
    expect(rects.map((r) => r.w)).toEqual([36, 18, 72]);
    expect(rects.every((r) => r.x + r.w === 400)).toBe(true);
    // Row [98, 99]: y 220..240 with a hairline gap.
    expect(rects[0]).toMatchObject({ y: 220, h: 19, fill: DARK_THEME.up, alpha: DEPTH_ALPHA });
    expect(rects[2]).toMatchObject({ fill: DARK_THEME.down, alpha: DEPTH_ALPHA_PARTIAL });
  });

  it('works in device pixels', () => {
    const { rects } = draw(BOOK, undefined, false, 2);
    expect(rects[2]).toMatchObject({ x: 800 - 144, w: 144, y: 320, h: 38 });
  });

  it('culls rows outside the pane and sizes by the rows in view', () => {
    const { rects } = draw({
      step: 1,
      levels: [level(200, 1000), level(40, 500), level(95, 2), level(96, 0), level(97, NaN)],
    });
    expect(rects).toHaveLength(1);
    expect(rects[0]!.w).toBe(72);
  });

  it.each(['linear', 'log', 'percent', 'indexed'] as const)('follows the %s scale', (mode) => {
    const { rects, ps } = draw(BOOK, mode);
    expect(rects).toHaveLength(3);
    expect(rects[0]!.y).toBe(Math.round(ps.priceToY(99)));
  });

  it('follows an inverted scale', () => {
    const { rects, ps } = draw(BOOK, undefined, true);
    expect(rects[0]!.y).toBe(Math.round(ps.priceToY(98)));
  });

  it('keeps a row at least one pixel tall and draws nothing without sizes', () => {
    const { rects } = draw({ step: 0.001, levels: [level(100, 1e-9)] });
    expect(rects[0]).toMatchObject({ h: 1, w: 72 });
    expect(draw({ step: 1, levels: [] }).rects).toEqual([]);
  });
});

describe('labels', () => {
  /** 20 px per unit: price p has its row centred at (110 - p - 0.5) * 20. */
  function labels(levels: DepthLevel[], paneTop = 0) {
    const ps = new PriceScale();
    ps.height = 400;
    ps.marginTop = 0;
    ps.marginBottom = 0;
    ps.setBase(100);
    ps.setAutoRange(90, 110);
    const texts: { text: string; x: number; y: number }[] = [];
    const backings: { x: number; w: number }[] = [];
    const ctx = {
      fillStyle: '',
      globalAlpha: 1,
      font: '',
      textAlign: '',
      textBaseline: '',
      save() {},
      restore() {},
      measureText: (t: string) => ({ width: t.length * 6 }),
      fillRect: (x: number, _y: number, w: number) => backings.push({ x, w }),
      fillText: (text: string, x: number, y: number) => texts.push({ text, x, y }),
    };
    drawDepthLabels(
      {
        ctx: ctx as unknown as CanvasRenderingContext2D,
        width: 400,
        height: 400,
        paneTop,
        priceScale: ps,
        theme: DARK_THEME,
      },
      { step: 1, levels },
    );
    return { texts, backings };
  }

  it('writes a label on a backing just left of its bar', () => {
    const { texts, backings } = labels([level(98, 10, { label: '10' }), level(99, 5)]);
    // The largest bar is 72 px long, so it starts at 328.
    expect(texts).toEqual([{ text: '10', x: 322, y: 230 }]);
    expect(backings).toEqual([{ x: 306, w: 20 }]);
  });

  it('never overlaps labels: the larger size wins', () => {
    const { texts } = labels([
      level(98, 5, { label: 'small' }),
      level(98.5, 9, { label: 'large' }),
      level(95, 3, { label: 'far' }),
    ]);
    expect(texts.map((t) => t.text)).toEqual(['large', 'far']);
  });

  it('leaves the area of the top toolbars free', () => {
    const top = level(108, 9, { label: 'top' });
    expect(labels([top]).texts).toEqual([]);
    expect(labels([top], 200).texts).toHaveLength(1);
  });

  it('draws a labelled bar stronger', () => {
    const { rects } = draw({ step: 1, levels: [level(98, 10, { label: '10' })] });
    expect(rects[0]!.alpha).toBe(DEPTH_ALPHA_LABELLED);
  });
});
