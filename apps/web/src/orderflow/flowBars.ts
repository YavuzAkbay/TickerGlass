/**
 * Order flow history for the chart (docs/design/order-flow.md): the stored bars of
 * `/api/orderflow/bars`, kept current with the `bars` frames of the flow socket.
 *
 * The running bar is never counted twice: an answer of the server already holds part of
 * the minute it was made in, so what the socket had said about that minute is taken off
 * the answer's bar, and the minute is then added from the socket alone. Once a minute
 * the last bars are asked for again, so the server stays the source of truth.
 */
import { isExpressionSymbol, parseInterval } from '@tickerglass/engine';
import { FLOW_PARTIAL } from '@tickerglass/indicators';
import type { OrderFlowVenues } from '@tickerglass/indicators';
import { ApiError } from '../api/client';
import { isBreadthSymbol } from '../breadth/symbol';
import { isLocalSymbol } from '../localdata/symbol';
import { isStatsSymbol } from '../statistics/symbol';
import type { BarsFrame, ErrorFrame, FlowBars, FlowBarsQuery, StatusFrame } from './api';
import { LIMIT_CODES, type FlowStream } from './stream';

export interface FlowDeps {
  fetchBars: (q: FlowBarsQuery) => Promise<FlowBars>;
  stream: Pick<FlowStream, 'subscribe'>;
  /** Unix seconds. Default: the clock. */
  now?: () => number;
}

/** The chart's displayed bar open times (unix s, ascending). */
export interface BarTimes {
  readonly length: number;
  readonly time: ArrayLike<number>;
}

/** The server answers with at most this many bars a request. */
export const MAX_BARS = 5000;
/** Older requests for one series (a bound when history is long). */
export const MAX_PAGES = 8;
/** After a minute rolls over, the server has saved it this much later. */
export const TAIL_DELAY_MS = 3000;
export const RETRY_MS = 30_000;
/** Waits between tries while the server says it is briefly unable to answer. */
export const UNAVAILABLE_RETRY_MS = [2000, 4000, 8000, 16_000, 30_000, 60_000] as const;
/** Waits between tries while the server is still filling in history; then it is left. */
export const PENDING_RETRY_MS = [1500, 2000, 3000, 4000, 8000, 15_000, 30_000, 60_000] as const;
/** The longest span the server reads for one request. */
export const MAX_RANGE_S = 366 * 86_400;
/** The longest stretch one request gets price levels for. */
export const MAX_LEVEL_SPAN_S = 7 * 86_400;

export const NOT_SHARED_MESSAGE =
  'The Level 2 source of this server is not shared with your account.';
export const NO_SOURCE_MESSAGE = 'No Level 2 source. Add one in Settings, Data source, Level 2.';
export const NO_TRADES_MESSAGE = 'Your Level 2 source has order books only, no trades.';
export const UNSUPPORTED_MESSAGE = 'Order flow data does not exist for this symbol.';
export const UNAVAILABLE_MESSAGE = 'Exchange data is briefly unavailable. Trying again.';
export const BUSY_MESSAGE = 'The server is streaming too many symbols. Trying again.';
export const TOO_MANY_MESSAGE = 'Order flow can follow 4 symbols at once.';
export const TOO_MANY_REQUESTS_MESSAGE = 'Too many history requests. Trying again.';
export const BAD_RANGE_MESSAGE = 'No order flow history for this range.';
export const USER_SYMBOLS_MESSAGE = 'Too many symbols across your windows. Trying again.';
export const SLOW_DOWN_MESSAGE = 'Symbols changed too fast. Trying again shortly.';
export const SOCKETS_MESSAGE = 'Too many order flow windows are open. Close one.';
export const BAD_INTERVAL_MESSAGE = 'Order flow data is not available on this interval.';

/** Why no order flow can exist for what the chart shows, else null. */
export function flowUnavailable(symbol: string, replay: boolean, brick: boolean): string | null {
  if (replay) return 'Order flow data is not available in replay.';
  if (brick) return 'Order flow data is not available on this chart type.';
  if (isLocalSymbol(symbol)) return 'Order flow data does not exist for imported (LOCAL:) symbols.';
  if (isBreadthSymbol(symbol)) return 'Order flow data does not exist for BREADTH: series.';
  if (isStatsSymbol(symbol)) return 'Order flow data does not exist for STATS: series.';
  if (isExpressionSymbol(symbol)) return 'Order flow data is not available for expressions.';
  return null;
}

const minuteOf = (t: number) => Math.floor(t / 60) * 60;

/** Index of the last time `<= t`, -1 when all are later. */
export function barAt(times: BarTimes, t: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times.time[mid]! <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** When a bar of `interval` that opens at `time` ends: months by the calendar. */
export function barEnds(interval: string, span: number): (time: number) => number {
  let months = 0;
  try {
    const { unit, count } = parseInterval(interval);
    if (unit === 'month') months = count;
  } catch {
    // Unknown interval strings keep the plain length.
  }
  if (!months) return (time) => time + span;
  return (time) => {
    // Half a day on: a bar stamped late on the eve of its month still counts as that month.
    const at = new Date((time + 43_200) * 1000);
    const index = at.getUTCFullYear() * 12 + at.getUTCMonth();
    const next = (Math.floor(index / months) + 1) * months;
    return Date.UTC(Math.floor(next / 12), next % 12, 1) / 1000;
  };
}

/**
 * The chart bar that holds `time`, -1 when none does. Days and longer are matched by
 * date: the server counts them from midnight UTC, a stock's daily bar may open later.
 */
export function barFor(
  times: BarTimes,
  time: number,
  span: number,
  end: (barTime: number) => number = (t) => t + span,
): number {
  const daily = span >= 86_400;
  const at = daily ? Math.floor(time / 86_400) * 86_400 : time;
  const i = barAt(times, daily ? at + 86_399 : at);
  return i >= 0 && at < end(times.time[i]!) ? i : -1;
}

export interface FlowFeedOptions {
  deps: FlowDeps;
  symbol: string;
  interval: string;
  /** Bar length in seconds (the last bar ends this long after its open). */
  span: number;
  times: BarTimes;
  /** `loading` or `problem` changed. */
  onStatus: () => void;
}

/**
 * The socket, the errors and the refetching that history loaders share: subclasses fetch
 * and hold the data.
 */
export abstract class FlowFeed {
  protected readonly opts: FlowFeedOptions;
  protected destroyed = false;
  /** Minute of the newest `bars` frame on this connection. */
  protected liveMinute: number | null = null;
  private reason: string | null = null;
  private failure: string | null = null;
  private limit: string | null = null;
  private answered = false;
  /** Minute from which data may be missing since the socket dropped. */
  private lostSince: number | null = null;
  private wasOpen = false;
  private release: (() => void) | null = null;
  private tailTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private unavailable = 0;
  /** Earliest tail asked for while a request was out. */
  private deferred: number | null = null;
  /** Ranges the server is still filling in. */
  private older: { from: number; to: number } | null = null;
  private newest: number | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingTries = 0;
  /** When the bar that opens at a time ends. */
  protected readonly end: (barTime: number) => number;

  constructor(opts: FlowFeedOptions) {
    this.opts = opts;
    this.end = barEnds(opts.interval, opts.span);
  }

  /** Subscribe to the socket; subclasses call it once their state is set up. */
  protected connect(): void {
    const sub = this.opts.deps.stream.subscribe(
      this.opts.symbol,
      { channels: ['bars'] },
      {
        onConnection: (state) => this.onConnection(state === 'open'),
        onStatus: (frame) => this.onSourceStatus(frame),
        onBars: (frame) => frame && this.onFrame(frame),
        onError: (frame) => this.onStreamError(frame),
      },
    );
    this.release = () => sub.release();
  }

  destroy(): void {
    this.destroyed = true;
    this.release?.();
    if (this.tailTimer) clearTimeout(this.tailTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.forgetPending();
  }

  /** History is still being filled in on the server: what is shown is not all of it. */
  get pending(): boolean {
    return this.older !== null || this.newest !== null;
  }

  /** Why there is nothing to show, else null. */
  get problem(): string | null {
    return this.reason ?? this.failure ?? this.limit;
  }

  /** No answer yet. */
  get loading(): boolean {
    return !this.answered && this.problem === null;
  }

  protected get now(): number {
    return this.opts.deps.now?.() ?? Date.now() / 1000;
  }

  /** Fetch what the chart needs and is not held yet. */
  abstract sync(): void;
  /** Ask again for everything from `from` on (bar open time). */
  protected abstract refetchTail(from: number): void;
  /** Ask again for a range the server had not finished; `to` null: up to now. */
  protected abstract refetch(from: number, to: number | null): void;
  protected abstract applyLive(frame: BarsFrame): void;
  /** The socket is gone: forget what it said. */
  protected abstract dropLive(): void;

  protected deferTail(from: number): void {
    this.deferred = Math.min(this.deferred ?? from, from);
  }

  protected runDeferredTail(): void {
    const from = this.deferred;
    if (from === null) return;
    this.deferred = null;
    this.refetchTail(from);
  }

  protected forgetPending(): void {
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.pendingTimer = null;
    this.older = this.newest = null;
    this.pendingTries = 0;
  }

  /** An answer for [from, to] said whether the server is still filling it in. */
  protected notePending(pending: boolean, from: number, to: number | null): void {
    const was = this.pending;
    if (pending) {
      if (to === null) this.newest = Math.min(this.newest ?? from, from);
      else
        this.older = {
          from: Math.min(this.older?.from ?? from, from),
          to: Math.max(this.older?.to ?? to, to),
        };
      this.armPending();
    } else {
      if (to === null && this.newest !== null && from <= this.newest) this.newest = null;
      if (this.older && from <= this.older.from && (to === null || to >= this.older.to))
        this.older = null;
      if (!this.pending) this.forgetPending();
    }
    if (was !== this.pending) this.opts.onStatus();
  }

  private armPending(): void {
    if (this.pendingTimer) return;
    const wait = PENDING_RETRY_MS[this.pendingTries];
    if (wait === undefined) {
      // The tries stay used up until an answer comes back whole.
      this.older = this.newest = null;
      this.opts.onStatus();
      return;
    }
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      this.pendingTries++;
      const { older, newest } = this;
      if (older) this.refetch(older.from, older.to);
      if (newest !== null) this.refetch(newest, null);
      // A request that could not go out now is tried at the next step.
      if (this.pending) this.armPending();
    }, wait);
  }

  protected succeeded(): void {
    this.unavailable = 0;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const changed = !this.answered || this.failure !== null;
    this.answered = true;
    this.failure = null;
    if (changed) this.opts.onStatus();
  }

  protected failed(err: unknown): void {
    const code =
      err instanceof ApiError
        ? (err.body as { code?: unknown } | null | undefined)?.code
        : undefined;
    let message: string;
    if (code === 'temporarily_unavailable' || code === 'too_many_requests') {
      const last = UNAVAILABLE_RETRY_MS.length - 1;
      this.retryIn(UNAVAILABLE_RETRY_MS[Math.min(this.unavailable++, last)]!);
      const passing =
        code === 'too_many_requests' ? TOO_MANY_REQUESTS_MESSAGE : UNAVAILABLE_MESSAGE;
      // What is loaded stays.
      if (this.answered || this.failure === passing) return;
      this.failure = passing;
      this.opts.onStatus();
      return;
    }
    if (code === 'no_source') message = NO_SOURCE_MESSAGE;
    else if (code === 'no_trades') message = NO_TRADES_MESSAGE;
    else if (code === 'bad_interval') message = BAD_INTERVAL_MESSAGE;
    else if (code === 'bad_range') message = BAD_RANGE_MESSAGE;
    else {
      message = `Could not load order flow data: ${err instanceof Error ? err.message : String(err)}`;
      this.retryIn(RETRY_MS);
      // A failed refresh keeps what is shown; the socket goes on and the next one retries.
      if (this.answered) return;
    }
    if (message === this.failure) return;
    this.failure = message;
    this.opts.onStatus();
  }

  private retryIn(ms: number): void {
    this.retryTimer ??= setTimeout(() => {
      this.retryTimer = null;
      this.sync();
      this.runDeferredTail();
    }, ms);
  }

  private onStreamError(frame: ErrorFrame | null): void {
    const code = frame?.code;
    const limit =
      !frame || !code || !LIMIT_CODES.has(code)
        ? null
        : code === 'too_many_active'
          ? BUSY_MESSAGE
          : code === 'too_many_user_symbols'
            ? USER_SYMBOLS_MESSAGE
            : code === 'slow_down'
              ? SLOW_DOWN_MESSAGE
              : code === 'too_many_sockets'
                ? SOCKETS_MESSAGE
                : code === 'too_many_symbols'
                  ? // The server says which limit: its own, or the stock source's.
                    frame.message
                  : TOO_MANY_MESSAGE;
    if (limit === this.limit) return;
    const had = this.limit;
    this.limit = limit;
    if (limit !== null && had === null) {
      // Nothing more arrives: as with a dropped socket.
      this.lostSince ??= this.liveMinute ?? minuteOf(this.now);
      this.liveMinute = null;
      this.dropLive();
    } else if (limit === null && this.lostSince !== null && this.wasOpen) {
      const since = this.lostSince;
      this.lostSince = null;
      this.tail(since);
    }
    this.opts.onStatus();
  }

  private onSourceStatus(frame: StatusFrame | null): void {
    if (!frame) return;
    const reason =
      frame.reason === 'not_shared'
        ? NOT_SHARED_MESSAGE
        : frame.reason === 'no_source'
          ? NO_SOURCE_MESSAGE
          : frame.reason === 'unsupported'
            ? UNSUPPORTED_MESSAGE
            : null;
    if (reason === this.reason) return;
    this.reason = reason;
    this.opts.onStatus();
    // A source was connected since the last try.
    if (reason === null && this.failure !== null) this.sync();
  }

  private onConnection(open: boolean): void {
    if (open) {
      const since = this.lostSince;
      this.lostSince = null;
      this.wasOpen = true;
      if (since !== null) this.tail(since);
      return;
    }
    if (!this.wasOpen) return;
    this.wasOpen = false;
    this.lostSince = this.liveMinute ?? minuteOf(this.now);
    this.liveMinute = null;
    this.dropLive();
  }

  private onFrame(frame: BarsFrame): void {
    if (this.destroyed || this.opts.symbol.toUpperCase() !== frame.symbol.toUpperCase()) return;
    const previous = this.liveMinute;
    if (previous !== null && frame.t < previous) return;
    this.liveMinute = frame.t;
    this.applyLive(frame);
    if (previous !== null && frame.t > previous && !this.tailTimer)
      this.tailTimer = setTimeout(() => {
        this.tailTimer = null;
        this.tail(previous);
      }, TAIL_DELAY_MS);
  }

  /** Refetch from the bar holding `minute`. */
  private tail(minute: number): void {
    if (this.destroyed) return;
    const { times } = this.opts;
    if (!times.length) return;
    this.refetchTail(times.time[Math.max(0, barAt(times, minute))]!);
  }
}

// ---------------------------------------------------------------------------
// Buy and sell volume per bar

export interface FlowColumns {
  buy: Float64Array;
  sell: Float64Array;
  /** Bit i = the i-th exchange of the history answer. 0: no data. */
  coverage: Float64Array;
}

/** Columns of `length` bars with no data. */
export function emptyColumns(length: number): FlowColumns {
  return {
    buy: new Float64Array(length).fill(NaN),
    sell: new Float64Array(length).fill(NaN),
    coverage: new Float64Array(length),
  };
}

interface Row {
  buy: number;
  sell: number;
  mask: number;
  /** What the socket had said of the running minute when this row arrived. */
  sub: { minute: number; buy: number; sell: number } | null;
  /** The answer was made during a minute the socket had not reported yet. */
  unmatched: boolean;
}

export interface FlowBarsOptions extends FlowFeedOptions {
  venues: OrderFlowVenues;
  /** Values changed from this bar time on. */
  onData: (from: number) => void;
}

export class FlowBarsLoader extends FlowFeed {
  private readonly venues: OrderFlowVenues;
  private readonly onData: (from: number) => void;
  /** Keyed by bar open time. */
  private readonly rows = new Map<number, Row>();
  /** minute -> exchange -> [buy, sell]. */
  private readonly live = new Map<number, Map<string, [number, number]>>();
  private order: string[] = [];
  /** Earliest time asked for and answered. */
  private loadedFrom: number | null = null;
  private busy = false;
  private pages = 0;

  constructor(opts: FlowBarsOptions) {
    super(opts);
    this.venues = opts.venues;
    this.onData = opts.onData;
    this.connect();
    this.sync();
  }

  sync(): void {
    const { times } = this.opts;
    if (this.destroyed || this.busy || !times.length) return;
    const first = times.time[0]!;
    if (this.loadedFrom === null) this.fetch(first, null);
    else if (first < this.loadedFrom && this.pages < MAX_PAGES) this.fetch(first, this.loadedFrom);
  }

  protected refetchTail(from: number): void {
    if (this.loadedFrom !== null) {
      this.fetch(from, null);
      return;
    }
    // The first load is out: its answer may be older than this.
    if (this.busy) this.deferTail(from);
    else this.sync();
  }

  protected refetch(from: number, to: number | null): void {
    this.fetch(from, to, true);
  }

  private fetch(from: number, to: number | null, again = false): void {
    const older = to !== null;
    // A repeat of a range already counted holds nothing else up.
    const blocks = !again && (older || this.loadedFrom === null);
    if (blocks) this.busy = true;
    if (older && !again) this.pages++;
    const { deps, symbol, interval, span } = this.opts;
    const end = to ?? Math.ceil(this.now);
    deps
      .fetchBars({
        symbol,
        interval,
        from: Math.floor(from),
        ...(older ? { to: Math.floor(to) } : {}),
        venues: this.venues,
      })
      .then((res) => {
        if (this.destroyed) return;
        if (blocks) this.busy = false;
        this.apply(res, older);
        // The server cuts long ranges to their newest bars.
        const covered = Math.max(from, end - Math.min(MAX_BARS * span, MAX_RANGE_S));
        this.loadedFrom = Math.min(this.loadedFrom ?? covered, covered);
        this.succeeded();
        this.notePending(res.pending === true, from, to);
        this.onData(older ? from : (res.t[0] ?? from));
        this.sync();
        this.runDeferredTail();
      })
      .catch((err: unknown) => {
        if (this.destroyed) return;
        if (blocks) this.busy = false;
        if (!older && this.loadedFrom !== null) this.deferTail(from);
        this.failed(err);
      });
  }

  private apply(res: FlowBars, older: boolean): void {
    // Bits follow the exchange order of the answer; keep one order for all answers.
    const bits = res.venues.map((v) => this.bit(v));
    for (let i = 0; i < res.t.length; i++) {
      let mask = 0;
      for (let b = 0; b < bits.length; b++)
        if (Math.floor(res.coverage[i]! / 2 ** b) % 2) mask |= bits[b]!;
      this.rows.set(res.t[i]!, {
        buy: res.buy[i]!,
        sell: res.sell[i]!,
        // A gap stays marked. The running bar is unfinished, which is not a gap.
        mask: res.partial[i] && this.now >= this.end(res.t[i]!) ? mask | FLOW_PARTIAL : mask,
        sub: null,
        unmatched: false,
      });
    }
    if (older) return;
    const minute = this.liveMinute;
    if (minute === null) {
      const last = res.t[res.t.length - 1];
      const row = last === undefined ? undefined : this.rows.get(last);
      if (row && this.now < this.end(last!)) row.unmatched = true;
      return;
    }
    // Finished minutes are in the answer now.
    for (const m of this.live.keys()) if (m < minute) this.live.delete(m);
    const t = res.t[res.t.length - 1];
    if (t !== undefined && minute >= t && minute < this.end(t)) this.match(t, minute);
  }

  private match(time: number, minute: number): void {
    const row = this.rows.get(time);
    if (!row) return;
    const [buy, sell] = this.minuteTotal(minute);
    row.sub = { minute, buy, sell };
    row.unmatched = false;
  }

  private bit(venue: string): number {
    let i = this.order.indexOf(venue);
    if (i < 0) i = this.order.push(venue) - 1;
    return 1 << i;
  }

  private minuteTotal(minute: number): [number, number] {
    let buy = 0;
    let sell = 0;
    for (const [b, s] of this.live.get(minute)?.values() ?? []) {
      buy += b;
      sell += s;
    }
    return [buy, sell];
  }

  protected applyLive(frame: BarsFrame): void {
    // An exchange missing from a frame keeps what it had reported for the minute.
    const held = this.live.get(frame.t) ?? new Map<string, [number, number]>();
    let any = false;
    for (const [venue, buy] of Object.entries(frame.buy)) {
      if (this.venues === 'binance' && venue !== 'binance') continue;
      held.set(venue, [buy, frame.sell[venue] ?? 0]);
      any = true;
    }
    if (!any) return;
    this.live.set(frame.t, held);
    for (const [t, row] of this.rows)
      if (row.unmatched && frame.t >= t && frame.t < this.end(t)) this.match(t, frame.t);
    this.onData(frame.t);
  }

  protected dropLive(): void {
    const first = Math.min(...this.live.keys());
    this.live.clear();
    for (const row of this.rows.values()) row.sub = null;
    if (Number.isFinite(first)) this.onData(first);
  }

  /** The values of chart bars [from, to). */
  columns(from: number, to: number): FlowColumns {
    const out = emptyColumns(Math.max(0, to - from));
    if (this.problem !== null) return out;
    const add = (time: number, buy: number, sell: number, mask: number) => {
      const i = barFor(this.opts.times, time, this.opts.span, this.end) - from;
      if (i < 0 || i >= out.buy.length) return;
      out.buy[i] = (Number.isNaN(out.buy[i]!) ? 0 : out.buy[i]!) + buy;
      out.sell[i] = (Number.isNaN(out.sell[i]!) ? 0 : out.sell[i]!) + sell;
      out.coverage[i] = out.coverage[i]! | mask;
    };
    // The row of each chart bar, by bar index.
    const byBar = new Map<number, Row>();
    for (const [t, row] of this.rows) {
      const i = barFor(this.opts.times, t, this.opts.span, this.end);
      if (i < from) continue;
      byBar.set(i, row);
      add(t, row.buy, row.sell, row.mask);
    }
    for (const [minute, venues] of this.live) {
      const i = barFor(this.opts.times, minute, this.opts.span, this.end);
      if (i < from) continue;
      const row = byBar.get(i);
      // A minute older than the answer's own is already in the row.
      if (row?.sub && minute < row.sub.minute) continue;
      for (const [venue, [buy, sell]] of venues) add(minute, buy, sell, this.bit(venue));
    }
    for (const [t, row] of this.rows) {
      if (row.sub && this.live.has(row.sub.minute)) add(t, -row.sub.buy, -row.sub.sell, 0);
    }
    for (let i = 0; i < out.buy.length; i++) {
      if (out.buy[i]! < 0) out.buy[i] = 0;
      if (out.sell[i]! < 0) out.sell[i] = 0;
    }
    return out;
  }
}
