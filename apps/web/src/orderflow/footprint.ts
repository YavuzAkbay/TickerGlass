/**
 * Price levels for the footprint study: only the bars in view (plus a margin) are asked
 * for, the running bar follows the socket, and what is far out of view is dropped.
 */
import type { FootprintData } from '@tickerglass/engine';
import type { BarsFrame, FlowBars } from './api';
import { barAt, barFor, FlowFeed, type FlowFeedOptions, MAX_LEVEL_SPAN_S } from './flowBars';

/** Bars held at most; past this only the range in view stays. */
export const MAX_CACHED_BARS = 3000;
/** The server sends levels for this many bars of a request at most. */
export const MAX_LEVEL_BARS = 1500;
export const DEBOUNCE_MS = 250;

export type LevelRow = [price: number, buy: number, sell: number];
type Table = Map<number, [number, number]>;

/** Add `rows` (times `sign`) into buckets of `step`, keyed by bucket number. */
function addRows(
  table: Table,
  rows: readonly (readonly [number, number, number])[],
  step: number,
  sign = 1,
): void {
  for (const [price, buy, sell] of rows) {
    const key = Math.floor(Math.round((price / step) * 1e6) / 1e6);
    const at = table.get(key);
    if (at) {
      at[0] += sign * buy;
      at[1] += sign * sell;
    } else table.set(key, [sign * buy, sign * sell]);
  }
}

/** Price rows of one bar, ascending, at `step`. */
export function mergeLevels(
  parts: readonly { rows: readonly (readonly [number, number, number])[]; sign?: 1 | -1 }[],
  step: number,
): LevelRow[] {
  const table: Table = new Map();
  for (const p of parts) addRows(table, p.rows, step, p.sign ?? 1);
  const digits = Math.min(10, Math.max(0, Math.ceil(-Math.log10(step)) + 2));
  const out: LevelRow[] = [];
  for (const [key, [buy, sell]] of [...table].sort((a, b) => a[0] - b[0])) {
    const b = Math.max(0, buy);
    const s = Math.max(0, sell);
    if (b + s > 1e-9) out.push([Number((key * step).toFixed(digits)), b, s]);
  }
  return out;
}

export interface FootprintFeedOptions extends FlowFeedOptions {
  /** The footprint's row size input; 0 = automatic. */
  rowSize: number;
  /** First and last bar times in view, null before there is data. */
  visible: () => { from: number; to: number } | null;
  onData: (data: FootprintData | null) => void;
}

export class FootprintFeed extends FlowFeed {
  rowSize: number;
  private readonly visible: FootprintFeedOptions['visible'];
  private readonly onData: FootprintFeedOptions['onData'];
  /** The server's answer per bar time. */
  private readonly rows = new Map<number, readonly LevelRow[]>();
  /** Levels per minute from the socket (all exchanges together). */
  private readonly live = new Map<number, readonly LevelRow[]>();
  /** What the socket had said of the running minute when the running bar arrived. */
  private sub: { bar: number; minute: number; rows: readonly LevelRow[] } | null = null;
  private unmatched: number | null = null;
  /** The rows handed to the engine; a changed bar gets a new array. */
  private shown = new Map<number, readonly LevelRow[]>();
  private serverStep = 0;
  /** Bar time range that was asked for and answered. */
  private covered: { from: number; to: number } | null = null;
  private busy = false;
  /** Bumped when what is held is thrown away: answers asked for before then are dropped. */
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Earliest time price levels exist for, null when none do; undefined: unknown. */
  levelsFrom: number | null | undefined;

  constructor(opts: FootprintFeedOptions) {
    super(opts);
    this.rowSize = opts.rowSize;
    this.visible = opts.visible;
    this.onData = opts.onData;
    this.connect();
    this.fetchView();
  }

  override destroy(): void {
    super.destroy();
    if (this.timer) clearTimeout(this.timer);
  }

  /** Price step of the rows shown. */
  get step(): number {
    return Math.max(this.serverStep, this.rowSize);
  }

  /** The view moved or bars were added: load what is missing, shortly. */
  sync(): void {
    if (this.destroyed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.fetchView();
    }, DEBOUNCE_MS);
  }

  setRowSize(rowSize: number): void {
    if (rowSize === this.rowSize) return;
    // A finer size needs finer rows from the server: ask again.
    this.rowSize = rowSize;
    this.serverStep = 0;
    this.generation++;
    this.busy = false;
    this.forgetPending();
    this.clear();
    this.onData(null);
    this.fetchView();
  }

  private clear(): void {
    this.rows.clear();
    this.shown.clear();
    this.covered = null;
    this.sub = null;
    this.unmatched = null;
  }

  /** Bar indices in view with a margin, at most what one request can carry. */
  private window(): { a: number; b: number; lo: number; hi: number } | null {
    const { times } = this.opts;
    const view = this.visible();
    if (!view || !times.length) return null;
    const last = times.length - 1;
    const lo = Math.max(0, barAt(times, view.from));
    const hi = Math.max(lo, barAt(times, view.to));
    // The view comes first; the margin gets what one request has left.
    const spare = Math.max(0, MAX_LEVEL_BARS - (hi - lo + 1));
    const margin = Math.min(Math.max(20, (hi - lo) >> 1), spare >> 1);
    const b = Math.min(last, hi + margin);
    let a = Math.max(0, lo - margin, b - MAX_LEVEL_BARS + 1);
    // One request only gets price levels for its newest days: ask for no more than that.
    const oldest = this.end(times.time[b]!) - MAX_LEVEL_SPAN_S;
    while (a < b && times.time[a]! < oldest) a++;
    return { a, b, lo: Math.max(a, lo), hi };
  }

  private fetchView(): void {
    if (this.destroyed || this.busy) return;
    const w = this.window();
    if (!w) return;
    const { time, length } = this.opts.times;
    const c = this.covered;
    // New bars past the covered end are the socket's, then the tail refetch's.
    if (c && time[w.lo]! >= c.from && (time[w.hi]! <= c.to || c.to >= time[length - 1]!)) return;
    this.fetch(time[w.a]!, w.b >= length - 1 ? null : time[w.b]!);
  }

  protected refetchTail(from: number): void {
    if (this.busy) {
      this.deferTail(from);
      return;
    }
    const c = this.covered;
    // Only when the running bar is part of what is held.
    if (c && c.to >= from) this.fetch(from, null);
  }

  protected refetch(from: number, to: number | null): void {
    if (!this.busy) this.fetch(from, to);
  }

  private fetch(from: number, to: number | null): void {
    this.busy = true;
    const { deps, symbol, interval } = this.opts;
    const step = this.rowSize > 0 ? this.step || this.rowSize : this.serverStep;
    const mine = this.generation;
    deps
      .fetchBars({
        symbol,
        interval,
        from: Math.floor(from),
        ...(to === null ? {} : { to: Math.floor(to) }),
        venues: 'all',
        levels: 1,
        ...(step > 0 ? { step } : {}),
      })
      .then((res) => {
        if (this.destroyed || mine !== this.generation) return;
        this.busy = false;
        this.apply(res, from, to);
        this.succeeded();
        this.notePending(res.pending === true, from, to);
        this.runDeferredTail();
        // The view may have moved while this was on its way.
        this.sync();
      })
      .catch((err: unknown) => {
        if (this.destroyed || mine !== this.generation) return;
        this.busy = false;
        if (to === null && this.covered) this.deferTail(from);
        this.failed(err);
      });
  }

  private apply(res: FlowBars, from: number, to: number | null): void {
    const step = res.levels?.step ?? 0;
    // Rows of another step do not line up with what is held.
    if (step > 0 && this.serverStep > 0 && step !== this.serverStep) this.clear();
    if (step > 0) this.serverStep = step;
    this.levelsFrom = res.levelsFrom;
    for (let i = 0; i < res.t.length; i++) {
      const rows = res.levels?.rows[i];
      const bar = this.barTime(res.t[i]!);
      // The engine looks the rows up by the chart's own bar times.
      if (rows?.length && bar !== null) {
        this.rows.set(bar, rows);
        this.shown.delete(bar);
      }
    }
    const { time, length } = this.opts.times;
    const end = to ?? time[length - 1] ?? from;
    const c = this.covered;
    this.covered =
      c && from <= c.to && end >= c.from
        ? { from: Math.min(from, c.from), to: Math.max(end, c.to) }
        : { from, to: end };
    if (to === null) this.matchTail(res);
    this.trim();
    this.publish();
  }

  private matchTail(res: FlowBars): void {
    const t = res.t[res.t.length - 1];
    const minute = this.liveMinute;
    this.sub = null;
    this.unmatched = null;
    if (minute !== null) for (const m of this.live.keys()) if (m < minute) this.live.delete(m);
    if (t === undefined || this.now >= this.end(t)) return;
    if (minute === null) this.unmatched = this.barTime(t);
    else if (minute >= t) {
      const bar = this.barTime(t);
      if (bar !== null) this.sub = { bar, minute, rows: this.live.get(minute) ?? [] };
    }
  }

  private trim(): void {
    if (this.rows.size <= MAX_CACHED_BARS) return;
    const w = this.window();
    if (!w) return;
    const lo = this.opts.times.time[w.a]!;
    const hi = this.opts.times.time[w.b]!;
    for (const t of this.rows.keys())
      if (t < lo || t > hi) {
        this.rows.delete(t);
        this.shown.delete(t);
      }
    this.covered = { from: lo, to: hi };
  }

  /** Open time of the chart bar that holds `time`. */
  private barTime(time: number): number | null {
    const i = barFor(this.opts.times, time, this.opts.span, this.end);
    return i < 0 ? null : this.opts.times.time[i]!;
  }

  protected applyLive(frame: BarsFrame): void {
    if (!frame.levels.length) return;
    // The server keeps a dropped exchange in the minute, and re-buckets all of it when the
    // conversion rate moves: the newest frame is the whole truth.
    this.live.set(frame.t, frame.levels);
    const bar = this.barTime(frame.t);
    if (bar === null) return;
    if (this.unmatched === bar) {
      this.sub = { bar, minute: frame.t, rows: frame.levels };
      this.unmatched = null;
    }
    // Before the first answer there is no step to group by.
    if (!(this.step > 0)) return;
    this.shown.delete(bar);
    this.publish();
  }

  protected dropLive(): void {
    this.live.clear();
    this.sub = null;
    this.shown.clear();
    this.publish();
  }

  /** Bar open time -> rows at `step`, live minutes included. */
  private publish(): void {
    const step = this.step;
    if (!(step > 0) || this.problem !== null) {
      this.onData(null);
      return;
    }
    const minutes = new Map<number, number[]>();
    for (const m of this.live.keys()) {
      const bar = this.barTime(m);
      if (bar === null) continue;
      if (this.sub?.bar === bar && m < this.sub.minute) continue;
      minutes.set(bar, [...(minutes.get(bar) ?? []), m]);
    }
    const next = new Map<number, readonly LevelRow[]>();
    for (const bar of new Set([...this.rows.keys(), ...minutes.keys()])) {
      const held = this.shown.get(bar);
      if (held) {
        next.set(bar, held);
        continue;
      }
      const parts: Parameters<typeof mergeLevels>[0][number][] = [
        { rows: this.rows.get(bar) ?? [] },
      ];
      for (const m of minutes.get(bar) ?? []) parts.push({ rows: this.live.get(m)! });
      if (this.sub?.bar === bar && this.live.has(this.sub.minute))
        parts.push({ rows: this.sub.rows, sign: -1 });
      next.set(bar, mergeLevels(parts, step));
    }
    this.shown = next;
    this.onData({ step, bars: next });
  }
}
