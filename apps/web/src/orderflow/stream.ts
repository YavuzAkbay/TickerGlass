/**
 * One shared `/ws/flow` socket per tab (docs/design/order-flow.md): reference-counted symbol
 * subscriptions, the needs of several users of a symbol merged into one server subscription,
 * reconnect with backoff, keepalive pings, and a pause while the page is hidden. Whenever the
 * socket goes away, everything shown is cleared: an old size must never look live.
 */
import type {
  BarsFrame,
  BookFrame,
  ErrorFrame,
  FlowChannel,
  FlowTrade,
  StatusFrame,
  TradesFrame,
} from './api';

export const RELEASE_GRACE_MS = 1500;
export const IDLE_CLOSE_MS = 5000;
export const PING_MS = 20_000;
/** No frame at all (not even a pong) for this long: the socket is dead, open a new one. */
export const SILENCE_MS = 45_000;
export const HIDDEN_GRACE_MS = 2000;
export const BACKOFF_MS = [1000, 2000, 4000, 8000, 16_000, 30_000] as const;
export const MAX_SYMBOLS = 4;
export const MIN_LEVELS = 5;
export const MAX_LEVELS = 200;
export const DEFAULT_LEVELS = 25;
/** Trades kept per symbol (the server's own limit). */
export const MAX_TRADES = 500;
/** Wait before asking again for a symbol that was refused for a limit (with jitter). */
export const LIMIT_RETRY_MS = 15_000;
/** Wait before a new socket after the server said this user has too many (with jitter). */
export const FULL_RETRY_MS = 30_000;
/** Close code of that refusal. */
export const FULL_CLOSE_CODE = 4429;
/** Refusals by the server that pass by themselves. */
const SERVER_LIMITS: ReadonlySet<string> = new Set([
  'too_many_active',
  'too_many_symbols',
  'too_many_user_symbols',
  'slow_down',
]);
/** Every code meaning "too many symbols": this tab's own limit and the server's. */
export const LIMIT_CODES: ReadonlySet<string> = new Set([
  'limit',
  'too_many_sockets',
  ...SERVER_LIMITS,
]);

export type FlowConnection = 'connecting' | 'open' | 'down' | 'paused';

export interface FlowWant {
  channels: readonly FlowChannel[];
  /** Price grouping: a number, null for automatic, left out for "whatever the others want". */
  step?: number | null | undefined;
  /** Book rows a side (5 to 200). */
  levels?: number | undefined;
}

export interface FlowHandlers {
  /** 'open' is the only state in which shown data is current. */
  onConnection?: (state: FlowConnection) => void;
  /** null: what was shown no longer holds. */
  onStatus?: (frame: StatusFrame | null) => void;
  /** null: clear the book. */
  onBook?: (frame: BookFrame | null) => void;
  /** `snapshot` replaces what is shown. */
  onTrades?: (trades: FlowTrade[], snapshot: boolean) => void;
  /** null: clear the running minute. */
  onBars?: (frame: BarsFrame | null) => void;
  /** null: an earlier error no longer applies. */
  onError?: (frame: ErrorFrame | null) => void;
}

export interface FlowSubscription {
  /** Change what this user needs; the handlers stay. */
  update: (want: FlowWant) => void;
  release: () => void;
}

export interface SocketLike {
  send: (data: string) => void;
  close: () => void;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev?: { code?: number }) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
}

export interface FlowStreamOptions {
  url?: string;
  createSocket?: (url: string) => SocketLike;
  isVisible?: () => boolean;
  random?: () => number;
}

interface User {
  want: FlowWant;
  handlers: FlowHandlers;
  /** Order of the last change, to settle two different steps. */
  seq: number;
}

interface Entry {
  users: Set<User>;
  seq: number;
  /** The `subscribe` frame the current socket was last sent, '' if none. */
  sent: string;
  status: StatusFrame | null;
  book: BookFrame | null;
  trades: FlowTrade[];
  bars: BarsFrame | null;
  error: ErrorFrame | null;
  drop: ReturnType<typeof setTimeout> | null;
  /** Waiting to ask again after the server refused. */
  retry: ReturnType<typeof setTimeout> | null;
}

const defaultUrl = (): string =>
  `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/flow`;

/** The one server subscription that covers every user of a symbol. */
export function mergeWants(wants: readonly (FlowWant & { seq: number })[]): {
  channels: FlowChannel[];
  step: number | null;
  levels: number;
} {
  const channels = (['book', 'trades', 'bars'] as const).filter((c) =>
    wants.some((w) => w.channels.includes(c)),
  );
  const chosen = wants.filter((w) => w.step !== undefined).sort((a, b) => b.seq - a.seq)[0];
  const levels = Math.max(0, ...wants.map((w) => w.levels ?? 0));
  return {
    channels: [...channels],
    step: chosen?.step ?? null,
    levels: Math.min(MAX_LEVELS, Math.max(MIN_LEVELS, Math.round(levels || DEFAULT_LEVELS))),
  };
}

export class FlowStream {
  private readonly opts: FlowStreamOptions;
  private entries = new Map<string, Entry>();
  private seq = 0;
  private socket: SocketLike | null = null;
  private open = false;
  private connection: FlowConnection = 'connecting';
  private attempt = 0;
  private running = false;
  private paused = false;
  private heard = false;
  /** The server's refusal of the last socket (too many for this user), else null. */
  private full: ErrorFrame | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private onVisibility: (() => void) | null = null;

  constructor(opts: FlowStreamOptions = {}) {
    this.opts = opts;
  }

  subscribe(symbol: string, want: FlowWant, handlers: FlowHandlers): FlowSubscription {
    const key = symbol.trim().toUpperCase();
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        users: new Set(),
        seq: 0,
        sent: '',
        status: null,
        book: null,
        trades: [],
        bars: null,
        error: null,
        drop: null,
        retry: null,
      };
      this.entries.set(key, entry);
    }
    if (entry.drop) clearTimeout(entry.drop);
    entry.drop = null;
    const user: User = { want, handlers, seq: ++this.seq };
    entry.users.add(user);
    entry.seq = user.seq;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.ensureRunning();
    this.sync();

    // A late joiner gets what the others already see.
    handlers.onConnection?.(this.connection);
    if (entry.status) handlers.onStatus?.(entry.status);
    if (entry.book && want.channels.includes('book')) handlers.onBook?.(entry.book);
    if (entry.trades.length && want.channels.includes('trades'))
      handlers.onTrades?.(entry.trades, true);
    if (entry.bars && want.channels.includes('bars')) handlers.onBars?.(entry.bars);
    if (entry.error) handlers.onError?.(entry.error);

    const mine = entry;
    return {
      update: (next) => {
        if (!mine.users.has(user)) return;
        user.want = next;
        user.seq = mine.seq = ++this.seq;
        this.sync();
      },
      release: () => {
        if (!mine.users.delete(user)) return;
        if (mine.users.size) {
          this.sync();
          return;
        }
        mine.drop = setTimeout(() => this.drop(key), RELEASE_GRACE_MS);
      },
    };
  }

  /** Subscribe everything afresh, after the server's sources or exchanges changed. */
  refresh(): void {
    if (!this.open) return;
    for (const e of this.entries.values()) this.stopRetry(e);
    for (const [key, e] of this.entries) {
      if (!e.sent) continue;
      this.send({ op: 'unsubscribe', symbol: key });
      e.sent = '';
      this.clear(e);
    }
    this.sync();
  }

  /** Stop everything (tests / teardown). */
  dispose(): void {
    for (const e of this.entries.values()) {
      if (e.drop) clearTimeout(e.drop);
      this.stopRetry(e);
    }
    this.entries.clear();
    this.stop();
  }

  // ------------------------------------------------------------ internals

  private get visible(): boolean {
    return this.opts.isVisible
      ? this.opts.isVisible()
      : typeof document === 'undefined' || document.visibilityState !== 'hidden';
  }

  private users(e: Entry): User[] {
    return [...e.users];
  }

  private emit(user: User, run: (h: FlowHandlers) => void): void {
    try {
      run(user.handlers);
    } catch (err) {
      console.warn('flow stream: handler failed', err);
    }
  }

  private setConnection(state: FlowConnection): void {
    if (this.connection === state) return;
    this.connection = state;
    for (const e of this.entries.values())
      for (const u of this.users(e)) this.emit(u, (h) => h.onConnection?.(state));
  }

  /** Forget what a symbol showed and tell its users to do the same. */
  private clear(e: Entry): void {
    e.status = e.book = e.bars = e.error = null;
    e.trades = [];
    for (const u of this.users(e))
      this.emit(u, (h) => {
        h.onStatus?.(null);
        h.onBook?.(null);
        h.onTrades?.([], true);
        h.onBars?.(null);
        h.onError?.(null);
      });
  }

  private stopRetry(e: Entry): void {
    if (e.retry) clearTimeout(e.retry);
    e.retry = null;
  }

  private refused(e: Entry, frame: ErrorFrame): void {
    e.sent = '';
    this.clear(e);
    e.error = frame;
    for (const u of this.users(e)) this.emit(u, (h) => h.onError?.(frame));
    const rnd = this.opts.random ? this.opts.random() : Math.random();
    this.stopRetry(e);
    // Never sooner than asked; the jitter only adds.
    const wait =
      frame.retryAfter === undefined
        ? LIMIT_RETRY_MS * (0.8 + rnd * 0.4)
        : frame.retryAfter * 1000 + rnd * 1000;
    e.retry = setTimeout(() => {
      e.retry = null;
      this.sync();
    }, Math.round(wait));
  }

  private drop(key: string): void {
    const e = this.entries.get(key);
    if (!e || e.users.size) return;
    if (e.drop) clearTimeout(e.drop);
    this.stopRetry(e);
    this.entries.delete(key);
    if (this.open && e.sent) this.send({ op: 'unsubscribe', symbol: key });
    this.sync(); // a symbol over the limit can move up
    if (!this.entries.size && this.running && !this.idleTimer)
      this.idleTimer = setTimeout(() => {
        this.idleTimer = null;
        if (!this.entries.size) this.stop();
      }, IDLE_CLOSE_MS);
  }

  /** Make the server's subscriptions match what the users need. */
  private sync(): void {
    if (!this.open) return;
    const live = [...this.entries]
      .filter(([, e]) => e.users.size)
      .sort((a, b) => b[1].seq - a[1].seq);
    const wanted = new Set(live.slice(0, MAX_SYMBOLS).map(([key]) => key));
    // Symbols waiting out their grace period give way first when the limit is reached.
    let held = [...this.entries].filter(([, e]) => e.sent).length;
    const adding = live.filter(([key, e]) => wanted.has(key) && !e.sent).length;
    for (const [key, e] of [...this.entries]) {
      if (!e.sent || wanted.has(key)) continue;
      if (e.users.size) {
        this.send({ op: 'unsubscribe', symbol: key });
        e.sent = '';
        held--;
        this.clear(e);
      } else if (held + adding > MAX_SYMBOLS) {
        if (e.drop) clearTimeout(e.drop);
        this.entries.delete(key);
        this.send({ op: 'unsubscribe', symbol: key });
        held--;
      }
    }
    for (const [key, e] of live) {
      if (!wanted.has(key)) {
        if (!e.error) {
          e.error = {
            type: 'error',
            code: 'limit',
            symbol: key,
            message: `Order flow can follow ${MAX_SYMBOLS} symbols at once.`,
          };
          const error = e.error;
          for (const u of this.users(e)) this.emit(u, (h) => h.onError?.(error));
        }
        continue;
      }
      if (e.retry) continue;
      const merged = mergeWants(this.users(e).map((u) => ({ ...u.want, seq: u.seq })));
      const frame = JSON.stringify({ op: 'subscribe', symbol: key, ...merged });
      if (frame === e.sent) continue;
      // A server refusal stands until the server answers for the symbol.
      if (!e.sent && e.error && !SERVER_LIMITS.has(e.error.code)) {
        e.error = null;
        for (const u of this.users(e)) this.emit(u, (h) => h.onError?.(null));
      }
      // A channel nobody wants any more would replay old data to the next user.
      if (!merged.channels.includes('book')) e.book = null;
      if (!merged.channels.includes('trades')) e.trades = [];
      if (!merged.channels.includes('bars')) e.bars = null;
      e.sent = frame;
      this.sendRaw(frame);
    }
  }

  private ensureRunning(): void {
    if (this.running) return;
    this.running = true;
    this.pingTimer = setInterval(() => {
      if (this.open) this.send({ op: 'ping' });
    }, PING_MS);
    if (typeof document !== 'undefined') {
      this.onVisibility = () => this.visibilityChanged();
      document.addEventListener('visibilitychange', this.onVisibility);
    }
    this.paused = !this.visible;
    if (this.paused) this.connection = 'paused';
    else this.connect();
  }

  /** Public for hosts without a `document` (tests). */
  visibilityChanged(): void {
    if (!this.running) return;
    if (this.visible) {
      if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
      this.hiddenTimer = null;
      if (!this.paused) return;
      this.paused = false;
      this.attempt = 0;
      this.connect();
    } else if (!this.hiddenTimer && !this.paused) {
      this.hiddenTimer = setTimeout(() => {
        this.hiddenTimer = null;
        this.paused = true;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        this.closeSocket('paused');
      }, HIDDEN_GRACE_MS);
    }
  }

  private stop(): void {
    this.running = false;
    this.paused = false;
    for (const t of [this.reconnectTimer, this.idleTimer, this.hiddenTimer]) if (t) clearTimeout(t);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.reconnectTimer = this.idleTimer = this.hiddenTimer = null;
    this.pingTimer = null;
    if (this.onVisibility && typeof document !== 'undefined')
      document.removeEventListener('visibilitychange', this.onVisibility);
    this.onVisibility = null;
    this.attempt = 0;
    this.closeSocket('connecting');
  }

  private closeSocket(state: FlowConnection): void {
    const ws = this.socket;
    this.socket = null;
    this.open = false;
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
    this.setConnection(state);
    for (const e of this.entries.values()) {
      e.sent = '';
      this.stopRetry(e);
      this.clear(e);
    }
    try {
      ws?.close();
    } catch {
      /* already closed */
    }
  }

  private connect(): void {
    if (this.socket || !this.running || this.paused) return;
    this.setConnection('connecting');
    const url = this.opts.url ?? defaultUrl();
    let ws: SocketLike;
    try {
      ws = this.opts.createSocket
        ? this.opts.createSocket(url)
        : (new WebSocket(url) as unknown as SocketLike);
    } catch (err) {
      console.warn('flow stream: socket could not be created', err);
      this.setConnection('down');
      this.scheduleReconnect();
      return;
    }
    this.socket = ws;
    ws.onopen = () => {
      if (this.socket !== ws) return;
      this.open = true;
      this.heard = false;
      this.full = null;
      this.setConnection('open');
      this.watch(ws);
      this.sync();
    };
    ws.onmessage = (ev) => {
      if (this.socket !== ws) return;
      this.watch(ws);
      this.onMessage(ev.data);
      // A refusal is no sign of a working server: the backoff goes on.
      if (!this.heard && !this.full) {
        this.heard = true;
        this.attempt = 0;
      }
    };
    const down = (ev?: unknown) => {
      if (this.socket !== ws) return;
      if ((ev as { code?: number } | undefined)?.code === FULL_CLOSE_CODE)
        this.full ??= { type: 'error', code: 'too_many_sockets', message: '' };
      this.closeSocket('down');
      const full = this.full;
      if (full)
        for (const e of this.entries.values()) {
          e.error = full;
          for (const u of this.users(e)) this.emit(u, (h) => h.onError?.(full));
        }
      this.scheduleReconnect();
    };
    ws.onclose = down;
    ws.onerror = down;
  }

  private watch(ws: SocketLike): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => {
      this.silenceTimer = null;
      if (this.socket !== ws) return;
      this.closeSocket('down');
      this.scheduleReconnect();
    }, SILENCE_MS);
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || !this.running || this.paused) return;
    const base = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)]!;
    this.attempt++;
    const rnd = this.opts.random ? this.opts.random() : Math.random();
    this.reconnectTimer = setTimeout(
      () => {
        this.reconnectTimer = null;
        this.connect();
      },
      Math.round((this.full ? FULL_RETRY_MS : base) * (0.8 + rnd * 0.4)),
    );
  }

  private onMessage(data: unknown): void {
    let msg: unknown;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (typeof msg !== 'object' || msg === null) return;
    const frame = msg as StatusFrame | BookFrame | TradesFrame | BarsFrame | ErrorFrame;
    if (frame.type === 'error') {
      if (frame.code === 'too_many_sockets') this.full = frame;
      const targets = frame.symbol
        ? [this.entries.get(frame.symbol.toUpperCase())]
        : [...this.entries.values()];
      for (const e of targets) {
        if (!e) continue;
        if (frame.symbol && SERVER_LIMITS.has(frame.code)) {
          if (e.sent) this.refused(e, frame);
          continue;
        }
        e.error = frame;
        for (const u of this.users(e)) this.emit(u, (h) => h.onError?.(frame));
      }
      return;
    }
    if (typeof frame.symbol !== 'string') return;
    const e = this.entries.get(frame.symbol.toUpperCase());
    if (!e || !e.sent) return; // released, or over the limit
    const to = (channel: FlowChannel | null, run: (h: FlowHandlers) => void) => {
      for (const u of this.users(e))
        if (!channel || u.want.channels.includes(channel)) this.emit(u, run);
    };
    if (frame.type === 'status') {
      if (e.error && SERVER_LIMITS.has(e.error.code)) {
        e.error = null;
        to(null, (h) => h.onError?.(null));
      }
      e.status = frame;
      to(null, (h) => h.onStatus?.(frame));
      // With no venue live there is no book left to believe in.
      if (e.book && !frame.venues.some((v) => v.state === 'live')) {
        e.book = null;
        to('book', (h) => h.onBook?.(null));
      }
    } else if (frame.type === 'book') {
      e.book = frame;
      to('book', (h) => h.onBook?.(frame));
    } else if (frame.type === 'trades') {
      const all = frame.snapshot ? frame.trades : e.trades.concat(frame.trades);
      e.trades = all.length > MAX_TRADES ? all.slice(all.length - MAX_TRADES) : all;
      to('trades', (h) => h.onTrades?.(frame.trades, frame.snapshot));
    } else if (frame.type === 'bars') {
      e.bars = frame;
      to('bars', (h) => h.onBars?.(frame));
    }
  }

  private send(msg: object): void {
    this.sendRaw(JSON.stringify(msg));
  }

  private sendRaw(data: string): void {
    try {
      this.socket?.send(data);
    } catch (err) {
      console.warn('flow stream: send failed', err);
    }
  }
}

let singleton: FlowStream | null = null;

/** The tab's shared stream. */
export function getFlowStream(): FlowStream {
  singleton ??= new FlowStream();
  return singleton;
}
