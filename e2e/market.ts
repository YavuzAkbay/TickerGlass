/**
 * Opt-in mock of the live market data a watchlist shows: `/api/quotes`,
 * `/api/quotes/extended`, `/api/sparklines`, `/api/performance/{symbol}`, `/api/news/{symbol}`,
 * `/api/events/{symbol}`, `/api/fundamentals/{symbol}` and the `/ws` quote stream. Not part of the auto fixture in ./fixtures.ts: only specs that
 * assert on prices call `mockMarket(page)`, before `page.goto`.
 *
 * The socket is fully mocked (no backend behind it). It answers `subscribe`
 * like the real hub (`{type:'subscribed'}`, then status "connected"), and
 * the test pushes frames with `pushTick` or drops the connection with
 * `close()`. `op: events` is answered like the hub does (topics recorded in
 * `eventTopics`) and `pushAlertFired` sends an `alert.fired` frame. After `close()` new connections are refused (so the client
 * stays in its polling fallback) until `reopen()`.
 */
import { readFileSync } from 'node:fs';
import type { Page, Route, WebSocketRoute } from '@playwright/test';

type Json = Record<string, unknown>;

export interface MockQuote {
  symbol: string;
  last: number | null;
  prevClose: number | null;
  change: number | null;
  changePercent: number | null;
  volume: number | null;
  currency: string | null;
  marketState: string | null;
  time: number | null;
}

/** A `GET /api/quotes` item with change and change% derived from last and prevClose. */
export function quote(symbol: string, last: number, prevClose: number, volume = 1_000_000) {
  return {
    symbol,
    last,
    prevClose,
    change: last - prevClose,
    changePercent: ((last - prevClose) / prevClose) * 100,
    volume,
    currency: 'USD',
    marketState: 'REGULAR',
    time: 1_790_000_000,
  } satisfies MockQuote;
}

/** A `tick` frame of `/ws`. */
export function tick(symbol: string, price: number, extra: Json = {}): Json {
  return {
    type: 'tick',
    symbol,
    price,
    change: null,
    changePercent: null,
    dayVolume: null,
    dayHigh: null,
    dayLow: null,
    time: Date.now(),
    marketHours: 1,
    ...extra,
  };
}

/** A `GET /api/sparklines` entry: daily closes (oldest first) with each bar's open time in unix seconds. */
export interface MockSparkline {
  closes: number[];
  time: number[];
}

/** A gently rising series of `n` daily closes ending at `last`. */
export function sparkline(last = 100, n = 30): MockSparkline {
  const day = 86_400;
  const end = 1_790_000_000;
  return {
    closes: Array.from({ length: n }, (_, i) => +(last - (n - 1 - i) * 0.1).toFixed(2)),
    time: Array.from({ length: n }, (_, i) => end - (n - 1 - i) * day),
  };
}

const PERIODS = ['1W', '1M', '3M', '6M', 'YTD', '1Y', '5Y'] as const;

export interface MarketOptions {
  /** Answers of `/api/quotes` by symbol; unknown symbols get a flat 100 / 99 quote. */
  quotes?: Record<string, MockQuote>;
  /** Answers of `/api/quotes/extended` by symbol; unknown symbols are left out. */
  extended?: Record<string, Json>;
  /** Answers of `/api/sparklines` by symbol (null: unknown); others get a rising 30-day series. */
  sparklines?: Record<string, MockSparkline | null>;
  /** Answers of `/api/performance/{symbol}`; unknown symbols get +1 % for every period. */
  performance?: Record<string, Json>;
  /** Answers of `/api/news/{symbol}`; unknown symbols get two headlines. */
  news?: Record<string, Json[]>;
  /** Answers of `/api/events/{symbol}`; unknown symbols get earnings in 6 days, a dividend and a split. */
  events?: Record<string, Json>;
  /** Answers of `/api/fundamentals/{symbol}`; unknown symbols get a small `info` block. */
  fundamentals?: Record<string, Json>;
  /**
   * `/api/screener/{status,fields,universe,lists,scan,presets,screens,runs}`. Default: the server
   * screener is off (`supported: false`) so the page runs its live-only engine on
   * the class universes served from `fixtures/screener-universe.json` (generated from the API's
   * `screener_data`). See `ScreenerMockOptions`.
   */
  screener?: ScreenerMockOptions;
}

/** One request of the detail pane's slow endpoints. */
export interface InfoRequest {
  kind: 'news' | 'events' | 'fundamentals';
  /** Upper-case symbol. */
  symbol: string;
  /** The `X-TickerGlass-Priority` header sent, if any. */
  priority: string | null;
}

export interface MockMarket {
  /** The screener endpoints' state and request log. */
  screener: ScreenerMock;
  /** Every `/api/quotes` request, as the decoded `symbols` query. */
  quoteRequests: string[];
  extendedRequests: string[];
  /** Every `/api/sparklines` request, as the decoded `symbols` query. */
  sparklineRequests: string[];
  /** Every `/api/news|events|fundamentals/{symbol}` request, in order. */
  infoRequests: InfoRequest[];
  /** Symbols of every `subscribe` frame received (all sockets, in order). */
  subscribed: string[];
  /** Currently open sockets. */
  readonly sockets: number;
  /** Send a frame to every open socket. */
  push(frame: Json): void;
  /** Send a `tick` frame; `extra` overrides fields (e.g. `{marketHours: 2}`). */
  pushTick(symbol: string, price: number, extra?: Json): void;
  /** Topic sets of every `op: events` frame received (all sockets, in order). */
  eventTopics: string[][];
  /** Send an `alert.fired` frame of topic `alerts` (docs/alerts.md section 1.6). */
  pushAlertFired(entry: Json, alert: Json): void;
  /** Close every socket and refuse new ones until `reopen()`. */
  close(): void;
  reopen(): void;
}

const defaultNews = (symbol: string): Json[] => [
  {
    id: `${symbol}-1`,
    title: `${symbol} unveils new product line`,
    publisher: 'Wire Service',
    url: `https://news.example.com/${symbol}/1`,
    time: Math.floor(Date.now() / 1000) - 3 * 3600,
    thumbnail: null,
  },
  {
    id: `${symbol}-2`,
    title: `Analysts weigh in on ${symbol}`,
    publisher: 'Daily Markets',
    url: `https://news.example.com/${symbol}/2`,
    time: Math.floor(Date.now() / 1000) - 26 * 3600,
    thumbnail: null,
  },
];

const defaultEvents = (): Json => {
  const day = 86_400;
  // UTC midnight of the local calendar day: the app counts "in N days" from the local date, which
  // differs from the UTC date around midnight in non-UTC zones.
  const now = new Date();
  const midnight = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 1000;
  return {
    earnings: [
      { t: midnight + 6 * day, epsEstimate: 1.23, epsActual: null, surprisePercent: null },
    ],
    dividends: [{ t: midnight - 30 * day, amount: 0.25 }],
    splits: [{ t: Date.UTC(2020, 7, 31) / 1000, ratio: 4 }],
  };
};

export async function mockMarket(page: Page, opts: MarketOptions = {}): Promise<MockMarket> {
  const sockets = new Set<WebSocketRoute>();
  let refuse = false;
  const screener = newScreenerMock(opts.screener);
  const m: MockMarket = {
    screener,
    quoteRequests: [],
    extendedRequests: [],
    sparklineRequests: [],
    infoRequests: [],
    subscribed: [],
    eventTopics: [],
    get sockets() {
      return sockets.size;
    },
    push: (frame) => {
      for (const ws of sockets) ws.send(JSON.stringify(frame));
    },
    pushTick: (symbol, price, extra) => m.push(tick(symbol, price, extra)),
    pushAlertFired: (entry, alert) =>
      m.push({ type: 'alert.fired', topic: 'alerts', entry, alert }),
    close: () => {
      refuse = true;
      for (const ws of [...sockets]) void ws.close();
      sockets.clear();
    },
    reopen: () => {
      refuse = false;
    },
  };
  const symbolsOf = (url: URL) =>
    (url.searchParams.get('symbols') ?? '').split(',').filter(Boolean);

  await page.route(
    (url) => url.pathname === '/api/quotes',
    async (route: Route) => {
      const url = new URL(route.request().url());
      m.quoteRequests.push(url.searchParams.get('symbols') ?? '');
      const out = symbolsOf(url).map(
        (s) => opts.quotes?.[s.toUpperCase()] ?? quote(s.toUpperCase(), 100, 99),
      );
      await route.fulfill({ json: out });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/quotes/extended',
    async (route: Route) => {
      const url = new URL(route.request().url());
      m.extendedRequests.push(url.searchParams.get('symbols') ?? '');
      const out = symbolsOf(url).flatMap((s) => {
        const e = opts.extended?.[s.toUpperCase()];
        return e ? [e] : [];
      });
      await route.fulfill({ json: out });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/sparklines',
    async (route: Route) => {
      const url = new URL(route.request().url());
      m.sparklineRequests.push(url.searchParams.get('symbols') ?? '');
      const n = Number(url.searchParams.get('limit')) || 30;
      const out: Record<string, MockSparkline | null> = {};
      for (const s of symbolsOf(url).map((x) => x.trim().toUpperCase())) {
        out[s] = s in (opts.sparklines ?? {}) ? opts.sparklines![s]! : sparkline(100, n);
      }
      await route.fulfill({ json: out });
    },
  );
  await page.route(
    (url) => url.pathname.startsWith('/api/performance/'),
    async (route: Route) => {
      const symbol = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()!)
        .trim()
        .toUpperCase();
      await route.fulfill({
        json: opts.performance?.[symbol] ?? {
          symbol,
          timezone: 'America/New_York',
          asOf: 1_790_000_000,
          last: 100,
          periods: PERIODS.map((key) => ({
            key,
            baseTime: 1_780_000_000,
            baseClose: 99,
            changePercent: 1.01,
          })),
        },
      });
    },
  );

  const infoRoute = (kind: InfoRequest['kind'], answer: (symbol: string) => unknown) =>
    page.route(
      (url) => url.pathname.startsWith(`/api/${kind}/`),
      async (route: Route) => {
        const req = route.request();
        const symbol = decodeURIComponent(new URL(req.url()).pathname.split('/').pop()!)
          .trim()
          .toUpperCase();
        m.infoRequests.push({
          kind,
          symbol,
          priority: (await req.allHeaders())['x-tickerglass-priority'] ?? null,
        });
        await route.fulfill({ json: answer(symbol) });
      },
    );
  await infoRoute('news', (symbol) => opts.news?.[symbol] ?? defaultNews(symbol));
  await infoRoute('events', (symbol) => opts.events?.[symbol] ?? defaultEvents());
  await infoRoute(
    'fundamentals',
    (symbol) =>
      opts.fundamentals?.[symbol] ?? {
        info: {
          trailingPE: 28.5,
          forwardPE: 25.1,
          beta: 1.2,
          dividendYield: 0.5,
          sector: 'Technology',
          industry: 'Consumer Electronics',
        },
        financials: {},
      },
  );

  await page.routeWebSocket('**/ws', (ws) => {
    if (refuse) {
      void ws.close();
      return;
    }
    sockets.add(ws);
    ws.onClose(() => sockets.delete(ws));
    ws.onMessage((raw) => {
      let msg: { op?: string; symbols?: string[]; topics?: string[] };
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.op === 'subscribe') {
        m.subscribed.push(...(msg.symbols ?? []));
        ws.send(JSON.stringify({ type: 'subscribed', symbols: msg.symbols ?? [] }));
        ws.send(JSON.stringify({ type: 'status', upstream: 'connected' }));
      } else if (msg.op === 'events') {
        const topics = msg.topics ?? [];
        m.eventTopics.push(topics);
        ws.send(JSON.stringify({ type: 'events', topics }));
      }
    });
    ws.send(JSON.stringify({ type: 'status', upstream: 'connected' }));
  });
  await routeScreener(page, screener);
  return m;
}

// ---------------------------------------------------------------------------
// GET /api/screener/snapshot (server screener nightly snapshot rows; WP6 watchlist columns)

/** Snapshot rows by upper-case symbol; symbols not listed are omitted (untracked). */
export interface SnapshotMockOptions {
  rows?: Record<string, Json>;
  asOf?: string;
  /** Answer with this status instead (e.g. 404 = endpoint absent). */
  status?: number;
}

export interface SnapshotMock {
  /** Every request, as the decoded `symbols` query. */
  requests: string[];
}

export async function mockSnapshots(
  page: Page,
  opts: SnapshotMockOptions = {},
): Promise<SnapshotMock> {
  const mock: SnapshotMock = { requests: [] };
  await page.route(
    (url) => url.pathname === '/api/screener/snapshot',
    async (route: Route) => {
      const url = new URL(route.request().url());
      const symbols = (url.searchParams.get('symbols') ?? '').split(',').filter(Boolean);
      mock.requests.push(symbols.join(','));
      if (opts.status) {
        await route.fulfill({ status: opts.status, json: { detail: 'not available' } });
        return;
      }
      const rows: Record<string, Json> = {};
      for (const s of symbols) {
        const r = opts.rows?.[s.toUpperCase()];
        if (r) rows[s.toUpperCase()] = r;
      }
      await route.fulfill({ json: { asOf: opts.asOf ?? '2026-11-05', rows } });
    },
  );
  return mock;
}

// ---------------------------------------------------------------------------
// /api/screener/* (server-side screener, docs/design/server-screener.md section 4)

type ScreenerPreset = 'off' | 'server' | 'first_run';

export interface ScreenerMockOptions {
  /**
   * `off` (default): `supported: false`, client mode. `server`: a finished snapshot.
   * `first_run`: supported, no snapshot yet, a run in progress.
   */
  mode?: ScreenerPreset;
  /** Snapshot rows the scan serves (default: `SCREENER_ROWS`). */
  rows?: Json[];
  /** `/screener/universe?cls=` answers by class; other classes get the fixture universe. */
  universe?: Record<string, Json>;
  /** Fail every `/screener/universe` request with this status (the API-unreachable state). */
  universeStatus?: number;
  /** Fail every scan with this status. */
  scanStatus?: number;
  /** An older API without `/screener/distribution` (404). */
  noDistribution?: boolean;
}

export interface ScreenerMock {
  readonly options: ScreenerMockOptions;
  /** Live status body; change it with `setStatus`. */
  status: Json;
  setStatus(patch: Json): void;
  /** Bodies of every `POST /screener/scan`, in order. */
  scanRequests: Json[];
  /** Bodies of every `POST /screener/distribution`. */
  distributionRequests: Json[];
  /** Bodies of every `POST /screener/runs`. */
  runRequests: Json[];
  /** Saved screens by id. */
  screens: Map<string, Json>;
  /** `METHOD /path` of every screens request. */
  screenRequests: string[];
  /** Number of `GET /screener/status` requests. */
  statusRequests: number;
}

/** The class universes of `GET /api/screener/universe`, in the API's `Universe` JSON shape. */
export const SCREENER_UNIVERSE: Record<string, Json> = JSON.parse(
  readFileSync(new URL('./fixtures/screener-universe.json', import.meta.url), 'utf8'),
) as Record<string, Json>;

const field = (id: string, over: Json = {}): Json => ({
  id,
  category: 'technical',
  type: 'number',
  unit: null,
  dimension: id,
  ops: ['>', '<', '>=', '<=', 'between'],
  crossable: false,
  available: true,
  enumValues: null,
  ...over,
});

/** A small field catalog in the shape of the frozen `/screener/fields` contract. */
export const SCREENER_FIELDS: Json[] = [
  field('last', {
    category: 'price',
    type: 'number',
    dimension: 'price',
    ops: ['>', '<', '>=', '<=', 'between', 'crossesAbove', 'crossesBelow', 'abovePct', 'belowPct'],
    crossable: true,
  }),
  field('sma200', {
    category: 'price',
    dimension: 'price',
    ops: ['>', '<', 'crossesAbove', 'crossesBelow'],
    crossable: true,
  }),
  field('chg1d', { category: 'price', type: 'percent', unit: '%', dimension: 'percent' }),
  field('perf1m', { category: 'performance', type: 'percent', unit: '%', dimension: 'percent' }),
  field('rsi14', {
    dimension: 'oscillator',
    ops: ['>', '<', '>=', '<=', 'between', 'crossesAbove', 'crossesBelow'],
    crossable: true,
  }),
  field('relVol', { category: 'volume' }),
  field('volume', { category: 'volume', type: 'int', dimension: 'volume' }),
  field('mcap', { category: 'fundamental', type: 'money', unit: 'USD', dimension: 'money' }),
  field('pe', { category: 'fundamental', available: false }),
  field('insiderNetValue90d', {
    category: 'insider',
    type: 'money',
    unit: 'USD',
    dimension: 'money',
  }),
  field('insiderNetShares90d', { category: 'insider', type: 'number', dimension: 'volume' }),
  field('insiderBuyers90d', {
    category: 'insider',
    type: 'int',
    dimension: 'int',
    ops: ['>', '<', '>=', '<=', 'between', '='],
  }),
  field('newHi52', { type: 'bool', ops: ['='] }),
  field('smaCross', { type: 'enum', ops: ['=', 'in'], enumValues: ['golden', 'death'] }),
  field('sector', {
    category: 'fundamental',
    type: 'enum',
    ops: ['=', 'in'],
    enumValues: ['Technology', 'Energy', 'Utilities'],
  }),
];

const srow = (symbol: string, name: string, values: Json): Json => ({
  symbol,
  name,
  cls: 'stocks',
  group: 'Technology',
  exchange: 'NASDAQ',
  stale: false,
  values,
});

/** Snapshot rows of the default scan fixture. */
export const SCREENER_ROWS: Json[] = [
  srow('NVDA', 'NVIDIA', {
    last: 100,
    chg1d: 1,
    volume: 2_000_000,
    rsi14: 28,
    mcap: 3e12,
    perf1m: 4.5,
    relVol: 1.2,
    sector: 'Technology',
  }),
  srow('MSFT', 'Microsoft', {
    last: 400,
    chg1d: -0.5,
    volume: 1_500_000,
    rsi14: 25,
    mcap: 2.9e12,
    perf1m: -2,
    relVol: 0.9,
    sector: 'Technology',
  }),
  srow('AAPL', 'Apple', {
    last: 200,
    chg1d: 0.2,
    volume: 3_000_000,
    rsi14: 55,
    mcap: 3.1e12,
    perf1m: 1.1,
    relVol: 1,
    sector: 'Technology',
  }),
  srow('TSLA', 'Tesla', {
    last: 250,
    chg1d: 3,
    volume: 5_000_000,
    rsi14: 71,
    mcap: 8e11,
    perf1m: 12,
    relVol: 2.4,
    sector: 'Technology',
  }),
];

const SCREENER_PRESETS: Json[] = [
  {
    id: 'oversold-large-caps',
    name: 'Oversold large caps',
    spec: {
      schemaVersion: 1,
      universe: { kind: 'class', cls: 'stocks' },
      filter: {
        op: 'and',
        rules: [
          { field: 'rsi14', op: '<', value: 30 },
          { field: 'mcap', op: '>', value: 1e10 },
        ],
      },
      sort: { field: 'rsi14', dir: 'asc' },
    },
  },
];

const SCREENER_LISTS: Json[] = [
  { id: 'sp500', name: 'S&P 500', kind: 'index', asOf: '2026-01', source: 'bundled', count: 500 },
  {
    id: 'ndx100',
    name: 'Nasdaq-100',
    kind: 'index',
    asOf: '2026-01',
    source: 'bundled',
    count: 100,
  },
];

/** A `/screener/status` body for a preset. */
export function screenerStatus(mode: ScreenerPreset): Json {
  const base = {
    enabled: true,
    supported: true,
    reason: null as string | null,
    provider: 'yahoo',
    asOf: '2026-11-05' as string | null,
    computedAt: new Date(Date.now() - 3 * 3600_000).toISOString() as string | null,
    fundamentalsAsOf: '2026-11-05',
    coverage: { tracked: 4, fresh: 4, stale: 0, failed: 0, tombstoned: 0 },
    running: null as Json | null,
    nextRunAt: null,
    budget: { ratePerMin: 24, tokensLastRun: 4 },
    barsRows: 1000,
  };
  if (mode === 'off')
    return {
      ...base,
      enabled: false,
      supported: false,
      reason: 'disabled',
      asOf: null,
      computedAt: null,
      fundamentalsAsOf: null,
    };
  if (mode === 'first_run')
    return {
      ...base,
      reason: 'first_run',
      asOf: null,
      computedAt: null,
      fundamentalsAsOf: null,
      coverage: { tracked: 4, fresh: 0, stale: 0, failed: 0, tombstoned: 0 },
      running: {
        runId: 1,
        kind: 'snapshot',
        done: 2,
        total: 4,
        startedAt: new Date().toISOString(),
        etaS: 120,
      },
    };
  return base;
}

export function newScreenerMock(opts: ScreenerMockOptions = {}): ScreenerMock {
  const mock: ScreenerMock = {
    options: opts,
    status: screenerStatus(opts.mode ?? 'off'),
    setStatus: (patch) => {
      mock.status = { ...mock.status, ...patch };
    },
    scanRequests: [],
    distributionRequests: [],
    runRequests: [],
    screens: new Map(),
    screenRequests: [],
    statusRequests: 0,
  };
  return mock;
}

type Rule = { field: string; op: string; value: unknown };
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

/** Tiny evaluator for the scan fixture: numeric comparisons and AND/OR groups. */
function matches(row: Json, node: Json): boolean {
  if (Array.isArray(node.rules)) {
    const results = (node.rules as Json[]).map((n) => matches(row, n));
    return node.op === 'or' ? results.some(Boolean) : results.every(Boolean);
  }
  const r = node as unknown as Rule;
  const v = (row.values as Json)[r.field];
  if (r.op === '=') return v === r.value;
  if (r.op === 'between' && Array.isArray(r.value))
    return (
      num(v) !== null && num(v)! >= (r.value[0] as number) && num(v)! <= (r.value[1] as number)
    );
  const a = num(v);
  const b = num(r.value);
  if (a === null || b === null) return false;
  switch (r.op) {
    case '>':
      return a > b;
    case '<':
      return a < b;
    case '>=':
      return a >= b;
    case '<=':
      return a <= b;
    default:
      return true;
  }
}

/** `/screener/distribution` over the fixture rows: cumulative counts and 26-bin histograms. */
function distribution(rows: Json[], body: Json): Json {
  const filter = body.filter as { op: string; rules: Json[] } | null | undefined;
  const steps = filter && (filter.op === 'and' || filter.rules.length === 1) ? filter.rules : [];
  let left = rows;
  const counts = steps.map((r) => (left = left.filter((row) => matches(row, r))).length);
  const fields: Json = {};
  for (const id of (body.fields as string[] | undefined) ?? []) {
    const values = rows.map((r) => num((r.values as Json)[id])).filter((v) => v !== null);
    if (!values.length) continue;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const bins = Array<number>(26).fill(0);
    for (const v of values) bins[Math.min(25, Math.floor(((v - min) / (max - min || 1)) * 26))]!++;
    fields[id] = { min, max, log: false, bins };
  }
  return { universe: rows.length, counts, fields };
}

async function routeScreener(page: Page, mock: ScreenerMock): Promise<void> {
  const base = (id: string) => `/api/screener/${id}`;
  await page.route(
    (url) => url.pathname.startsWith('/api/screener/') && url.pathname !== '/api/screener/snapshot',
    async (route: Route) => {
      const req = route.request();
      const url = new URL(req.url());
      const method = req.method();
      const path = url.pathname;
      let body: Json = {};
      try {
        body = req.postData() ? (JSON.parse(req.postData()!) as Json) : {};
      } catch {
        body = {};
      }
      if (path === base('status')) {
        mock.statusRequests++;
        return route.fulfill({ json: mock.status });
      }
      if (path === base('fields'))
        return route.fulfill({ json: { version: 1, fields: SCREENER_FIELDS } });
      if (path === base('presets')) return route.fulfill({ json: SCREENER_PRESETS });
      if (path === base('lists')) return route.fulfill({ json: SCREENER_LISTS });
      if (path === base('universe')) {
        if (mock.options.universeStatus)
          return route.fulfill({
            status: mock.options.universeStatus,
            json: { detail: 'e2e: universe unavailable' },
          });
        const cls = url.searchParams.get('cls') ?? '';
        const u = mock.options.universe?.[cls] ?? SCREENER_UNIVERSE[cls];
        return u
          ? route.fulfill({ json: u })
          : route.fulfill({ status: 422, json: { detail: 'e2e: unknown class' } });
      }
      if (path === base('runs') && method === 'POST') {
        mock.runRequests.push(body);
        if (mock.status.running)
          return route.fulfill({ status: 409, json: { detail: 'a run is already in progress' } });
        return route.fulfill({ status: 202, json: { runId: 2 } });
      }
      if (path === base('distribution') && method === 'POST') {
        mock.distributionRequests.push(body);
        if (mock.options.noDistribution)
          return route.fulfill({ status: 404, json: { detail: 'Not Found' } });
        return route.fulfill({ json: distribution(mock.options.rows ?? SCREENER_ROWS, body) });
      }
      if (path === base('scan') && method === 'POST') {
        mock.scanRequests.push(body);
        const fail = mock.options.scanStatus;
        if (fail)
          return route.fulfill({
            status: fail,
            json: { detail: { code: 'bad_value', message: 'e2e scan failure', path: 'rules[0]' } },
          });
        let rows = mock.options.rows ?? SCREENER_ROWS;
        if (body.filter) rows = rows.filter((r) => matches(r, body.filter as Json));
        const sort = body.sort as { field: string; dir: string } | undefined;
        if (sort) {
          const k = (r: Json) => num((r.values as Json)[sort.field]);
          rows = [...rows].sort((x, y) => {
            const a = k(x);
            const b = k(y);
            if (a === null) return b === null ? 0 : 1;
            if (b === null) return -1;
            return sort.dir === 'asc' ? a - b : b - a;
          });
        }
        const offset = (body.offset as number) ?? 0;
        const limit = (body.limit as number) ?? 100;
        return route.fulfill({
          json: {
            asOf: '2026-11-05',
            computedAt: new Date().toISOString(),
            provider: 'yahoo',
            total: rows.length,
            offset,
            limit,
            coverage: { universe: 4, withSnapshot: 4 },
            rows: rows.slice(offset, offset + limit),
          },
        });
      }
      if (path === base('screens') || path.startsWith(base('screens') + '/')) {
        mock.screenRequests.push(`${method} ${path.slice('/api'.length)}`);
        const id = decodeURIComponent(path.slice(base('screens').length + 1));
        const now = new Date().toISOString();
        if (!id) {
          if (method === 'GET') return route.fulfill({ json: [...mock.screens.values()] });
          if (method === 'POST') {
            const sid = String(body.id);
            if (mock.screens.has(sid))
              return route.fulfill({
                status: 409,
                json: { detail: { message: 'exists', current: mock.screens.get(sid) } },
              });
            const screen = {
              id: sid,
              name: body.name,
              spec: body.spec,
              alert: body.alert ?? null,
              revision: 1,
              createdAt: now,
              updatedAt: now,
            };
            mock.screens.set(sid, screen);
            return route.fulfill({ status: 201, json: screen });
          }
        } else {
          const cur = mock.screens.get(id);
          if (!cur) return route.fulfill({ status: 404, json: { detail: 'not found' } });
          if (method === 'GET') return route.fulfill({ json: cur });
          if (method === 'DELETE') {
            mock.screens.delete(id);
            return route.fulfill({ status: 204 });
          }
          if (method === 'PUT' || method === 'PATCH') {
            if (body.revision !== undefined && body.revision !== cur.revision)
              return route.fulfill({
                status: 409,
                json: { detail: { message: 'conflict', current: cur } },
              });
            const next = {
              ...cur,
              ...body,
              id,
              revision: (cur.revision as number) + 1,
              updatedAt: now,
            };
            mock.screens.set(id, next);
            return route.fulfill({ json: next });
          }
        }
      }
      return route.fulfill({ status: 501, json: { detail: `e2e: unexpected ${method} ${path}` } });
    },
  );
}

// ---------------------------------------------------------------------------
// GET /api/screener/hotlists (Hotlists sidebar panel; docs/screener.md)

export interface HotlistsMockOptions {
  /** Rows per kind; kinds without an entry answer an empty ranking. */
  rows?: Partial<Record<string, Json[]>>;
  /** `asOf` of every answer; null = no snapshot yet. Default `2026-11-05`. */
  asOf?: string | null;
}

export interface HotlistsMock {
  /** Query of every `GET /screener/hotlists`, in order. */
  requests: { kind: string; universe: string; limit: string }[];
}

/** A hotlist row. */
export const hotlistRow = (
  symbol: string,
  value: number | null,
  last: number | null,
  chg1d: number | null,
): Json => ({ symbol, name: `${symbol} Inc`, value, last, chg1d });

/**
 * Answers `/api/screener/hotlists`. Call after `mockMarket` (the later route wins over its
 * `/api/screener/*` catch-all), before `page.goto`.
 */
export async function mockHotlists(
  page: Page,
  opts: HotlistsMockOptions = {},
): Promise<HotlistsMock> {
  const mock: HotlistsMock = { requests: [] };
  await page.route(
    (url) => url.pathname === '/api/screener/hotlists',
    (route: Route) => {
      const q = new URL(route.request().url()).searchParams;
      const kind = q.get('kind') ?? '';
      const universe = q.get('universe') ?? '';
      mock.requests.push({ kind, universe, limit: q.get('limit') ?? '' });
      const asOf = opts.asOf === undefined ? '2026-11-05' : opts.asOf;
      return route.fulfill({
        json: { kind, asOf, universe, rows: asOf === null ? [] : (opts.rows?.[kind] ?? []) },
      });
    },
  );
  return mock;
}

// ---------------------------------------------------------------------------
// GET /api/breadth/universes and the `BREADTH:` series bars (market overview; docs/breadth.md)

export interface BreadthMockOptions {
  /** Universe codes with stored breadth (default `SP500` and `NDX100`; none = before the first run). */
  universes?: string[];
  /** Latest value per metric (merged over the defaults). */
  latest?: Record<string, number | null>;
  /** Latest session day. Default `2026-11-05`. */
  to?: string;
}

export interface BreadthMock {
  /** Every `BREADTH:` symbol whose bars were asked for. */
  barRequests: string[];
  universeRequests: number;
}

const BREADTH_METRICS: [string, string][] = [
  ['ABOVE20', '% above 20-day MA'],
  ['ABOVE50', '% above 50-day MA'],
  ['ABOVE200', '% above 200-day MA'],
  ['HIGHS', 'New 52-week highs'],
  ['LOWS', 'New 52-week lows'],
  ['NHNL', 'New highs - new lows'],
  ['ADV', 'Advancers'],
  ['DEC', 'Decliners'],
  ['NETADV', 'Net advances'],
  ['ADLINE', 'Advance/decline line'],
  ['MCO', 'McClellan oscillator'],
];

const BREADTH_LATEST: Record<string, number | null> = {
  ABOVE20: 42.5,
  ABOVE50: 61.2,
  ABOVE200: 70.8,
  HIGHS: 38,
  LOWS: 12,
  NHNL: 26,
  ADV: 310,
  DEC: 180,
  NETADV: 130,
  ADLINE: 2400,
  MCO: -4.1,
};

/** Answers `/api/breadth/universes` and the bars of `BREADTH:` symbols (60 sessions ending in `latest`). */
export async function mockBreadth(page: Page, opts: BreadthMockOptions = {}): Promise<BreadthMock> {
  const mock: BreadthMock = { barRequests: [], universeRequests: 0 };
  const codes = opts.universes ?? ['SP500', 'NDX100'];
  const to = opts.to ?? '2026-11-05';
  const latest = { ...BREADTH_LATEST, ...opts.latest };
  const names: Record<string, string> = {
    SP500: 'S&P 500',
    NDX100: 'Nasdaq-100',
    STOCKS: 'All tracked stocks',
  };
  await page.route(
    (url) => url.pathname === '/api/breadth/universes',
    (route: Route) => {
      mock.universeRequests++;
      return route.fulfill({
        json: {
          universes: codes.map((code) => ({
            universe: code,
            name: names[code] ?? code,
            from: '2026-01-05',
            to,
            days: 200,
            members: code === 'NDX100' ? 100 : 500,
            computedAt: 1_790_000_000,
            latest,
            symbols: Object.fromEntries(BREADTH_METRICS.map(([m]) => [m, `BREADTH:${code}.${m}`])),
          })),
          metrics: BREADTH_METRICS.map(([metric, name]) => ({ metric, name })),
        },
      });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/bars',
    (route: Route) => {
      const q = new URL(route.request().url()).searchParams;
      const symbol = q.get('symbol') ?? '';
      if (!symbol.startsWith('BREADTH:')) return route.fallback();
      mock.barRequests.push(symbol);
      const metric = symbol.split('.').pop() ?? '';
      const end = latest[metric] ?? 0;
      const day = 86_400;
      const last = Date.parse(`${to}T00:00:00Z`) / 1000;
      const n = 60;
      const t = Array.from({ length: n }, (_, i) => last - (n - 1 - i) * day);
      const c = Array.from(
        { length: n },
        (_, i) =>
          +(end + Math.sin(i / 5) * 3 - (n - 1 - i) * 0.05 + (i === n - 1 ? 0 : 0.8)).toFixed(2),
      );
      return route.fulfill({
        json: { symbol, interval: '1d', t, o: c, h: c, l: c, c, v: c.map(() => 0) },
      });
    },
  );
  return mock;
}

export interface BarsMock {
  /** `symbol:limit` of every `/api/bars` request this mock answered. */
  requests: string[];
}

export interface BarsMockOptions {
  /** Last session (UTC date), default 2026-11-05. */
  to?: string;
  /** Symbols answered with an error (HTTP 500). */
  fail?: string[];
  /** Symbols with only this many bars (too short for a rotation graph). */
  short?: Record<string, number>;
  /** Seconds added to every bar time of a symbol (e.g. -3600: stamped 23:00 UTC the evening before). */
  offsets?: Record<string, number>;
}

/** Deterministic phase and drift of a symbol (a small string hash). */
function barsSeed(symbol: string): { phase: number; period: number; drift: number } {
  let h = 7;
  for (const ch of symbol) h = (h * 31 + ch.charCodeAt(0)) % 9973;
  return { phase: (h % 100) / 16, period: 18 + (h % 23), drift: ((h % 11) - 5) / 4000 };
}

/**
 * Answers `/api/bars` for every symbol except `BREADTH:` ones (left to `mockBreadth`): weekday
 * daily bars ending on `to`, newest `limit` of them, a seeded wave plus drift per symbol (SPY is
 * a plain slow climb so the others rotate against it). Use without `?feed=synthetic`.
 */
export async function mockBars(page: Page, opts: BarsMockOptions = {}): Promise<BarsMock> {
  const mock: BarsMock = { requests: [] };
  const last = Date.parse(`${opts.to ?? '2026-11-05'}T00:00:00Z`) / 1000;
  const day = 86_400;
  await page.route(
    (url) => url.pathname === '/api/bars',
    (route: Route) => {
      const q = new URL(route.request().url()).searchParams;
      const symbol = q.get('symbol') ?? '';
      if (symbol.startsWith('BREADTH:')) return route.fallback();
      const limit = Math.min(Number(q.get('limit')) || 300, 1500);
      mock.requests.push(`${symbol}:${limit}`);
      if (opts.fail?.includes(symbol))
        return route.fulfill({ status: 500, json: { error: 'mock failure' } });
      const off = opts.offsets?.[symbol] ?? 0;
      const n = Math.min(limit, opts.short?.[symbol] ?? limit);
      const t: number[] = [];
      for (let s = last; t.length < n; s -= day) {
        const wd = new Date(s * 1000).getUTCDay();
        if (wd !== 0 && wd !== 6) t.unshift(s);
      }
      const { phase, period, drift } =
        symbol === 'SPY' ? { phase: 0, period: 1, drift: 0.0002 } : barsSeed(symbol);
      const amp = symbol === 'SPY' ? 0 : 0.05;
      const c = t.map(
        (_, i) =>
          +(100 * (1 + drift * i) * (1 + amp * Math.sin((i / period) * 2 + phase))).toFixed(3),
      );
      return route.fulfill({
        json: {
          symbol,
          interval: '1d',
          t: t.map((x) => x + off),
          o: c,
          h: c,
          l: c,
          c,
          v: c.map(() => 1000),
          hasMore: false,
        },
      });
    },
  );
  return mock;
}

// ---------------------------------------------------------------------------
// Order flow: `/ws/flow` and `/api/orderflow/*` (docs/design/order-flow.md)

export const FLOW_VENUES = ['binance', 'coinbase', 'kraken', 'okx', 'bybit', 'bitstamp'];
const FLOW_NAMES: Record<string, string> = {
  binance: 'Binance',
  coinbase: 'Coinbase',
  kraken: 'Kraken',
  okx: 'OKX',
  bybit: 'Bybit',
  bitstamp: 'Bitstamp',
};

export interface FlowMock {
  /** Every frame the app sent. */
  frames: Json[];
  /** Every REST call, as `METHOD /path body`. */
  calls: string[];
  readonly sockets: number;
  push(frame: Json): void;
  /** Send `status` with these exchanges not live. */
  drop(...ids: string[]): void;
  close(): void;
  reopen(): void;
}

export interface FlowMockOptions {
  /** Answer subscriptions with `status` `kind: 'none'` and this reason. */
  none?: 'no_source' | 'not_shared' | 'unsupported';
  /** Build the book around the chart's last close, with a few large resting orders. */
  atChart?: boolean;
  /** A source test answers that the market is closed. */
  marketClosed?: boolean;
}

/** The page's chart bars, so that mocked order flow lines up with what is drawn. */
async function chartBars(page: Page) {
  return page.evaluate(() => {
    const { store } = (
      window as unknown as {
        chart: {
          store: {
            length: number;
            time: Float64Array;
            high: Float64Array;
            low: Float64Array;
            open: Float64Array;
            close: Float64Array;
          };
        };
      }
    ).chart;
    return Array.from({ length: store.length }, (_, i) => ({
      t: store.time[i]!,
      open: store.open[i]!,
      high: store.high[i]!,
      low: store.low[i]!,
      close: store.close[i]!,
    }));
  });
}

/** 1, 2 or 5 times a power of ten, at least `x`. */
function niceStep(x: number): number {
  const p = 10 ** Math.floor(Math.log10(x));
  return Number(([1, 2, 5, 10].find((m) => m * p >= x)! * p).toPrecision(1));
}

/** `GET /api/orderflow/bars` for the chart's bars: the same numbers on every call. */
async function flowHistory(page: Page, query: URLSearchParams): Promise<Json> {
  const all = await chartBars(page);
  const from = Number(query.get('from') ?? 0);
  const to = Number(query.get('to') ?? Infinity);
  const wave = (i: number, k: number) => 0.5 + 0.5 * Math.sin(i * k + k * 7);
  const picked = all.map((b, i) => ({ ...b, i })).filter((b) => b.t >= from && b.t <= to);
  const buy = picked.map(
    (b) => +(40 + 90 * wave(b.i, 0.9) + (b.close >= b.open ? 50 : 0)).toFixed(3),
  );
  const sell = picked.map(
    (b) => +(40 + 90 * wave(b.i, 1.7) + (b.close < b.open ? 50 : 0)).toFixed(3),
  );
  const recent = all.slice(-200);
  const spread = recent.reduce((a, b) => a + b.high - b.low, 0) / (recent.length || 1);
  const step = Math.max(Number(query.get('step') ?? 0), niceStep(spread / 9 || 1));
  return {
    symbol: query.get('symbol'),
    interval: query.get('interval'),
    t: picked.map((b) => b.t),
    buy,
    sell,
    // The older third of the history has Binance only.
    coverage: picked.map((b) => (b.i < all.length / 3 ? 1 : 63)),
    partial: picked.map((b) => (b.i < all.length / 3 ? 1 : 0)),
    venues: FLOW_VENUES,
    capabilities: { depth: true, trades: true },
    levelsFrom: all[Math.max(0, all.length - 400)]?.t ?? null,
    ...(query.get('levels') === '1'
      ? {
          levels: {
            step,
            rows: picked.map((b) => {
              if (b.i < all.length - 400) return [];
              const lo = Math.floor(b.low / step);
              const n = Math.min(60, Math.floor(b.high / step) - lo + 1);
              const mid = (b.open + b.close) / 2 / step;
              return Array.from({ length: n }, (_, k) => {
                const near = 1 / (1 + Math.abs(lo + k - mid) / 3);
                const size = (s: number) => +(1 + 30 * near * wave(b.i + k * 3, s)).toFixed(3);
                return [+((lo + k) * step).toFixed(6), size(1.3), size(2.1)];
              });
            }),
          },
        }
      : {}),
  };
}

export async function mockOrderFlow(page: Page, opts: FlowMockOptions = {}): Promise<FlowMock> {
  const sockets = new Set<WebSocketRoute>();
  let refuse = false;
  let symbol = 'BTC-USD';
  const status = (out: string[] = []): Json => ({
    type: 'status',
    symbol,
    kind: opts.none ? 'none' : 'crypto',
    source: null,
    capabilities: { depth: !opts.none, trades: !opts.none },
    venues: opts.none
      ? []
      : FLOW_VENUES.map((id) => ({
          id,
          name: FLOW_NAMES[id],
          state: out.includes(id) ? 'stale' : 'live',
          pair: id === 'binance' || id === 'okx' ? 'BTC/USDT' : 'BTC/USD',
          converted: id === 'binance' || id === 'okx',
        })),
    ...(opts.none ? { reason: opts.none } : {}),
  });
  const book = (step: number, levels: number, at = 64_000): Json => {
    // Large resting orders, a few rows away from the price on each side.
    const wall = (i: number, dir: 1 | -1) =>
      !opts.atChart ? 0 : i === (dir === 1 ? 17 : 24) ? 14 : i === (dir === 1 ? 55 : 48) ? 9 : 0;
    const side = (dir: 1 | -1) =>
      Array.from({ length: levels }, (_, i) => [
        +(at + dir * (i + (dir === 1 ? 1 : 0)) * step).toFixed(6),
        0.2 + ((i * 7) % 11) / 4 + wall(i, dir),
        63,
        i < (opts.atChart ? 140 : 14) ? 1 : 0,
      ]);
    return {
      type: 'book',
      symbol,
      t: Date.now(),
      step,
      steps: [1, 10, 50, 100],
      venues: FLOW_VENUES,
      bids: side(-1),
      asks: side(1),
      best: {
        bid: { price: 63_999.99, size: 0.4213, venue: 'binance' },
        ask: { price: 64_000.1, size: 1.2045, venue: 'coinbase' },
      },
      spread: { value: 0.01, venue: 'binance' },
      mid: 64_000.05,
      imbalance: 0.18,
      share: {
        binance: 0.41,
        coinbase: 0.23,
        kraken: 0.14,
        okx: 0.11,
        bybit: 0.07,
        bitstamp: 0.04,
      },
    };
  };
  const m: FlowMock = {
    frames: [],
    calls: [],
    get sockets() {
      return sockets.size;
    },
    push: (frame) => {
      for (const ws of sockets) ws.send(JSON.stringify(frame));
    },
    drop: (...ids) => m.push(status(ids)),
    close: () => {
      refuse = true;
      for (const ws of [...sockets]) void ws.close();
      sockets.clear();
    },
    reopen: () => {
      refuse = false;
    },
  };

  await page.routeWebSocket('**/ws/flow', (ws) => {
    if (refuse) {
      void ws.close();
      return;
    }
    sockets.add(ws);
    ws.onClose(() => sockets.delete(ws));
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw)) as Json & {
        op: string;
        symbol?: string;
        step?: number | null;
        levels?: number;
      };
      m.frames.push(msg);
      if (msg.op === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
      if (msg.op !== 'subscribe') return;
      symbol = msg.symbol!;
      ws.send(JSON.stringify(status()));
      if (opts.none) return;
      if (opts.atChart)
        void chartBars(page).then((bars) => {
          const last = bars.at(-1)!.close;
          const step = niceStep(last * 0.0006);
          const at = Math.floor(last / step) * step;
          ws.send(JSON.stringify(book(step, msg.levels ?? 25, at)));
        });
      else ws.send(JSON.stringify(book(msg.step ?? 10, msg.levels ?? 25)));
      const now = Date.now();
      ws.send(
        JSON.stringify({
          type: 'trades',
          symbol,
          snapshot: true,
          trades: Array.from({ length: 60 }, (_, i) => [
            now - (60 - i) * 700,
            64_000 + ((i * 13) % 9) - 4,
            i % 10 === 0 ? 2.5 : 0.004 + ((i * 3) % 17) / 100,
            i % 3 === 0 ? -1 : 1,
            FLOW_VENUES[i % 6],
          ]),
        }),
      );
    });
  });

  const MB = 1024 * 1024;
  const settings = {
    venues: FLOW_VENUES.map((id) => ({
      id,
      name: FLOW_NAMES[id]!,
      enabled: true,
      state: 'live' as string | null,
    })),
    storage: {
      maxBytes: 500 * MB,
      keepDays: 30 as number | null,
      record: ['BTC-USD'],
      usedBytes: 64 * MB,
      oldest: 1_798_000_000,
      newest: 1_798_600_000,
      symbols: [
        {
          symbol: 'BTC-USD',
          bytes: 48 * MB,
          from: 1_798_000_000,
          to: 1_798_600_000,
          bytesPerDay: 7 * MB,
        },
        {
          symbol: 'ETH-USD',
          bytes: 16 * MB,
          from: 1_798_400_000,
          to: 1_798_600_000,
          bytesPerDay: null,
        },
      ],
    },
  };
  // The payloads of `routes/orderflow_sources.py` and each source's settings.
  const field = (name: string, label: string, value: string | boolean, secret = false) => ({
    name,
    env: '',
    label,
    secret,
    required: secret,
    set: false,
    value: secret ? null : value,
    source: null as 'app' | null,
  });
  const key = (name: string, label: string) => field(name, label, '', true);
  const source = (
    id: string,
    name: string,
    description: string,
    trades: boolean,
    login: boolean,
    terms: string,
    fields: ReturnType<typeof field>[],
  ) => ({
    id,
    name,
    description,
    capabilities: { depth: true, trades },
    fields,
    login: login
      ? { state: 'needed', url: null as string | null, expiresAt: null as number | null }
      : null,
    configured: false,
    active: false,
    shared: false,
    tested: false,
    terms,
  });
  const sources = {
    active: null as string | null,
    sources: [
      source(
        'databento',
        'Databento',
        'Pay-as-you-go market data. Live depth needs a plan and licence that include it.',
        true,
        false,
        'Databento licences live data per dataset and user. Databento lists live Nasdaq depth as commercial use only.',
        [key('api_key', 'API key'), field('dataset', 'Dataset', 'XNAS.ITCH')],
      ),
      source(
        'ibkr',
        'Interactive Brokers',
        'Depth through your own Client Portal Gateway. One order book at a time.',
        false,
        false,
        'Interactive Brokers market data is licensed to the account holder only.',
        [
          field('gateway', 'Gateway address', 'https://localhost:5000'),
          field('account', 'Account (empty: the selected one)', ''),
          field('trust_self_signed', "Trust the gateway's self-signed certificate", false),
          field(
            'take_over',
            'Take over the session (logs out your other Interactive Brokers sessions)',
            false,
          ),
        ],
      ),
      source(
        'schwab',
        'Schwab',
        'Depth from your Schwab brokerage account, through your own developer app.',
        false,
        true,
        'Schwab market data is for your own use under your developer agreement.',
        [
          key('app_key', 'App key'),
          key('app_secret', 'App secret'),
          field('callback', 'Callback address', 'https://127.0.0.1'),
        ],
      ),
      source(
        'tradestation',
        'TradeStation',
        'Depth from your TradeStation account.',
        false,
        true,
        'TradeStation market data is for your own use under your account agreement.',
        [
          key('api_key', 'API key'),
          key('api_secret', 'API secret'),
          field('callback', 'Callback address', 'http://localhost:3000'),
        ],
      ),
    ],
  };
  await page.route(
    (url) => url.pathname.startsWith('/api/orderflow/'),
    async (route: Route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname.slice('/api/orderflow'.length);
      const method = req.method();
      const body = req.postData() ? (JSON.parse(req.postData()!) as Json) : null;
      m.calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`);
      if (path === '/bars') {
        if (opts.none === 'no_source')
          return route.fulfill({
            status: 404,
            json: { detail: 'no order flow source', code: 'no_source' },
          });
        // The chart is read from the page, which may be gone when a late request arrives.
        const json = await flowHistory(page, new URL(req.url()).searchParams).catch(() => null);
        return json ? route.fulfill({ json }) : route.abort().catch(() => {});
      }
      if (path === '/settings') {
        if (method === 'PUT') {
          const { venues, ...storage } = body as { venues?: Record<string, boolean> };
          for (const v of settings.venues) v.enabled = venues?.[v.id] ?? v.enabled;
          Object.assign(settings.storage, storage);
        }
        return route.fulfill({ json: settings });
      }
      if (path === '/history' && method === 'DELETE') {
        Object.assign(settings.storage, { usedBytes: 0, symbols: [] });
        return route.fulfill({ status: 204 });
      }
      const view = () => route.fulfill({ json: sources });
      const refuse = (detail: string, code = 'invalid') =>
        route.fulfill({ status: 400, json: { detail, code } });
      if (path === '/sources') return view();
      if (path === '/sources/active' && method === 'PUT') {
        const id = body!.id as string | null;
        if (id !== null && !sources.sources.some((x) => x.id === id && x.configured))
          return refuse('Connect this source first', 'not_configured');
        sources.active = id;
        for (const x of sources.sources) x.active = x.id === id;
        return view();
      }
      const action = /^\/sources\/([a-z]+)\/(config|login|test)$/.exec(path);
      const found = sources.sources.find((x) => x.id === action?.[1]);
      if (action && found) {
        if (action[2] === 'test') {
          if (!found.configured) return refuse('Connect this source first', 'not_configured');
          return route.fulfill({
            json: {
              ok: true,
              symbol: 'AAPL',
              ...(opts.marketClosed
                ? {
                    code: 'market_closed',
                    error: 'Connected. The market is closed, so no order book arrived.',
                  }
                : {}),
            },
          });
        }
        if (action[2] === 'login') {
          if (!found.login || !found.configured)
            return refuse('Save your keys first', 'not_configured');
          found.login.state = 'ok';
          found.login.expiresAt = Math.floor(Date.now() / 1000) + 7 * 86_400;
          return view();
        }
        if (method === 'DELETE') {
          Object.assign(found, { configured: false, active: false, shared: false });
          if (sources.active === found.id) sources.active = null;
          for (const f of found.fields) Object.assign(f, { set: false, source: null });
          if (found.login) Object.assign(found.login, { url: null, state: 'needed' });
          return view();
        }
        const values = (body!.values ?? {}) as Record<string, string | null>;
        if (!Object.keys(values).length && !found.configured)
          return refuse('Connect this source first', 'not_configured');
        for (const f of found.fields) {
          const v = values[f.name];
          if (v === undefined) continue;
          f.set = v !== null;
          f.source = v === null ? null : 'app';
          if (!f.secret && v !== null) f.value = typeof f.value === 'boolean' ? v === 'true' : v;
        }
        found.configured = true;
        found.shared = (body!.shared as boolean | null | undefined) ?? found.shared;
        if (found.login) found.login.url = 'https://login.example.com/authorize';
        return view();
      }
      return route.fulfill({ status: 404, json: { detail: 'not mocked' } });
    },
  );
  return m;
}
