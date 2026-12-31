/**
 * Depth on chart: while switched on, the chart follows the live book of its symbol and
 * labels the few largest resting orders on their bars. A size that is no longer live is cleared at once.
 */
import { type DepthData, type DepthLevel } from '@tickerglass/engine';
import type { ChartSession } from '../chart/session';
import { replayFeed } from '../chart/feed';
import type { BookFrame } from './api';
import { useDepthPrefs } from './depthPrefs';
import { flowUnavailable } from './flowBars';
import { fmtSize } from './format';
import { getFlowStream, type FlowStream, type FlowSubscription } from './stream';

/** Book rows a side asked for: far enough from the price to be worth drawing. */
export const DEPTH_LEVELS = 200;
/** A level must rest this long before it is labelled. */
export const LABEL_AFTER_MS = 2000;
export const LABELS_PER_SIDE = 2;
/** A labelled level keeps its label while it stays among this many largest. */
export const KEEP_RANK = 4;
/** A label needs a size of at least this many times the side's middle one. */
export const LARGE = 2;
/** Least distance between two labels, as a part of the price range in view. */
export const LABEL_GAP = 0.045;

export function depthData(book: BookFrame): DepthData {
  const levels: DepthLevel[] = [];
  for (const side of ['bid', 'ask'] as const)
    for (const [price, size, , full] of side === 'bid' ? book.bids : book.asks)
      levels.push({ price, size, side, full: full === 1 });
  return { step: book.step, levels };
}

export interface PriceRange {
  low: number;
  high: number;
}

export interface Labelled {
  price: number;
  size: number;
  side: 'bid' | 'ask';
}

/** Which levels to label, steady over book updates. */
export class DepthLabels {
  /** `side:price` -> when it first ranked, and whether it carries a label. */
  private readonly seen = new Map<string, { since: number; shown: boolean }>();

  clear(): void {
    this.seen.clear();
  }

  pick(data: DepthData, now: number, range: PriceRange | null): Labelled[] {
    const gap = range ? (range.high - range.low) * LABEL_GAP : 0;
    const candidates: (Labelled & { key: string; shown: boolean })[] = [];
    const ranked = new Set<string>();
    for (const side of ['bid', 'ask'] as const) {
      const levels = data.levels.filter(
        (l) =>
          l.side === side &&
          l.size > 0 &&
          (!range || (l.price >= range.low && l.price <= range.high)),
      );
      if (!levels.length) continue;
      const sizes = levels.map((l) => l.size).sort((a, b) => a - b);
      const floor = sizes[sizes.length >> 1]! * LARGE;
      const top = [...levels].sort((a, b) => b.size - a.size).slice(0, KEEP_RANK);
      top.forEach((l, rank) => {
        const key = `${side}:${l.price}`;
        let at = this.seen.get(key);
        const large = l.size >= floor;
        if (!at) {
          if (rank >= LABELS_PER_SIDE || !large) return;
          this.seen.set(key, (at = { since: now, shown: false }));
        } else if (!at.shown && (rank >= LABELS_PER_SIDE || !large)) return;
        ranked.add(key);
        if (now - at.since >= LABEL_AFTER_MS)
          candidates.push({ key, price: l.price, size: l.size, side, shown: at.shown });
      });
    }
    for (const key of this.seen.keys()) if (!ranked.has(key)) this.seen.delete(key);
    // Labels already there stay; then the larger size wins a crowded spot.
    candidates.sort((a, b) => Number(b.shown) - Number(a.shown) || b.size - a.size);
    const out: Labelled[] = [];
    const count = { bid: 0, ask: 0 };
    for (const c of candidates) {
      const fits =
        count[c.side] < LABELS_PER_SIDE && out.every((o) => Math.abs(o.price - c.price) >= gap);
      this.seen.get(c.key)!.shown = fits;
      if (!fits) continue;
      count[c.side]++;
      out.push({ price: c.price, size: c.size, side: c.side });
    }
    return out;
  }
}

/** "14.95", "1.2K": no trailing zeros, which would read as thousands. */
const labelSize = (size: number): string =>
  size < 100 ? String(Number(size.toPrecision(4))) : fmtSize(size);

/** `data` with the sizes of the picked levels written on them. */
export function withLabels(data: DepthData, labels: readonly Labelled[]): DepthData {
  if (!labels.length) return data;
  const picked = new Set(labels.map((l) => `${l.side}:${l.price}`));
  return {
    step: data.step,
    levels: data.levels.map((l) =>
      picked.has(`${l.side}:${l.price}`) ? { ...l, label: labelSize(l.size) } : l,
    ),
  };
}

/** Highest high and lowest low of the bars in view, with the price scale's usual margin. */
function rangeInView(chart: ChartSession['chart']): PriceRange | null {
  const view = chart.getVisibleTimeRange();
  const { store } = chart;
  if (!view) return null;
  let low = Infinity;
  let high = -Infinity;
  for (let i = store.length - 1; i >= 0; i--) {
    const t = store.time[i]!;
    if (t > view.to) continue;
    if (t < view.from) break;
    low = Math.min(low, store.low[i]!);
    high = Math.max(high, store.high[i]!);
  }
  if (!(high >= low)) return null;
  const pad = (high - low) * 0.1;
  return { low: low - pad, high: high + pad };
}

export function attachDepth(
  session: Pick<ChartSession, 'chart' | 'view'>,
  stream: () => Pick<FlowStream, 'subscribe'> = getFlowStream,
): () => void {
  const { chart } = session;
  const labels = new DepthLabels();
  let sub: FlowSubscription | null = null;
  let subscribed = '';
  /** Labels a level that rested long enough while no newer book arrived. */
  let timer: ReturnType<typeof setTimeout> | null = null;

  const stopTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const clear = () => {
    stopTimer();
    labels.clear();
    chart.setDepth(null);
  };

  const draw = (data: DepthData) =>
    chart.setDepth(withLabels(data, labels.pick(data, Date.now(), rangeInView(chart))));

  const show = (book: BookFrame) => {
    const data = depthData(book);
    draw(data);
    stopTimer();
    timer = setTimeout(() => draw(data), LABEL_AFTER_MS);
  };

  const sync = () => {
    const { symbol } = session.view.getState();
    const on =
      useDepthPrefs.getState().onChart &&
      flowUnavailable(symbol, replayFeed.mode === 'replay', false) === null;
    const want = on ? symbol : '';
    if (want === subscribed) return;
    sub?.release();
    sub = null;
    subscribed = want;
    clear();
    if (!want) return;
    sub = stream().subscribe(
      want,
      { channels: ['book'], levels: DEPTH_LEVELS },
      {
        onConnection: (state) => {
          if (state !== 'open') clear();
        },
        onBook: (book) => {
          if (!book) clear();
          else if (book.symbol.toUpperCase() === want.toUpperCase()) show(book);
        },
      },
    );
  };

  sync();
  const offs = [
    useDepthPrefs.subscribe(sync),
    session.view.subscribe(sync),
    // Replay starting or stopping reloads the series.
    chart.on('seriesChange', (c) => {
      if (c.kind === 'reset') sync();
    }),
  ];
  return () => {
    offs.forEach((off) => off());
    sub?.release();
    sub = null;
    clear();
  };
}
