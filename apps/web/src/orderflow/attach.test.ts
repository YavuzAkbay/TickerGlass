import { describe, expect, it, vi } from 'vitest';
import { depthData, DepthLabels, withLabels, LABEL_AFTER_MS } from './attach';
import { bookFrame } from './fixtures';

// The app's feed reads the page address when imported.
vi.mock('../chart/feed', () => ({ replayFeed: { mode: 'live' } }));

const data = (bids: [number, number][], asks: [number, number][] = []) =>
  depthData(
    bookFrame({
      bids: bids.map(([p, s]) => [p, s, 1, 1]),
      asks: asks.map(([p, s]) => [p, s, 1, 1]),
    }),
  );

/** Ten quiet rows below 1000, with `big` sizes placed over them. */
const bids = (big: Record<number, number>) =>
  data(Array.from({ length: 10 }, (_, i) => 1000 - i * 10).map((p) => [p, big[p] ?? 1]));

const range = { low: 800, high: 1100 };
const prices = (l: { price: number }[]) => l.map((x) => x.price);

describe('DepthLabels', () => {
  it('labels a large order only after it rested for a while', () => {
    const labels = new DepthLabels();
    expect(labels.pick(bids({ 960: 9 }), 0, range)).toEqual([]);
    expect(labels.pick(bids({ 960: 9 }), LABEL_AFTER_MS - 1, range)).toEqual([]);
    expect(labels.pick(bids({ 960: 9 }), LABEL_AFTER_MS, range)).toEqual([
      { price: 960, size: 9, side: 'bid' },
    ]);
  });

  it('starts over for an order that came and went', () => {
    const labels = new DepthLabels();
    labels.pick(bids({ 960: 9 }), 0, range);
    labels.pick(bids({}), 1000, range);
    expect(labels.pick(bids({ 960: 9 }), LABEL_AFTER_MS, range)).toEqual([]);
  });

  it('keeps a label while the order stays among the largest, without flicker', () => {
    const labels = new DepthLabels();
    labels.pick(bids({ 960: 9, 920: 8 }), 0, range);
    expect(prices(labels.pick(bids({ 960: 9, 920: 8 }), 2000, range))).toEqual([960, 920]);
    // Two new, larger orders: the old labels stay until the new ones have rested.
    const crowd = bids({ 960: 9, 920: 8, 990: 20, 930: 30 });
    expect(prices(labels.pick(crowd, 2500, range))).toEqual([960, 920]);
    expect(prices(labels.pick(crowd, 4600, range))).toEqual([960, 920]);
  });

  it('labels nothing when every row is alike, and skips rows out of view', () => {
    const labels = new DepthLabels();
    labels.pick(bids({}), 0, range);
    expect(labels.pick(bids({}), 5000, range)).toEqual([]);
    const far = bids({ 910: 50 });
    labels.pick(far, 6000, { low: 950, high: 1100 });
    expect(labels.pick(far, 9000, { low: 950, high: 1100 })).toEqual([]);
  });

  it('never places two labels on top of each other', () => {
    const labels = new DepthLabels();
    const close = bids({ 1000: 9, 990: 8 });
    labels.pick(close, 0, { low: 500, high: 1500 });
    expect(prices(labels.pick(close, 3000, { low: 500, high: 1500 }))).toEqual([1000]);
  });

  it('writes the size on the picked level only', () => {
    const out = withLabels(data([[1000, 12.5]], [[1010, 12.5]]), [
      { price: 1010, size: 12.5, side: 'ask' },
    ]);
    expect(out.levels.map((l) => l.label)).toEqual([undefined, '12.5']);
  });
});
