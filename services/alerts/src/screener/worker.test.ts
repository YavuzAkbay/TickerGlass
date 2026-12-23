/** Screener script columns: the worker against a fake API (docs/alerts.md §2.9). */
import { afterEach, describe, expect, it } from 'vitest';
import type { AlertSpec } from '@tickerglass/alerts';
import { IndicatorRuntime } from '@tickerglass/indicators';
import { ApiClient } from '../api';
import { loadConfig } from '../config';
import { silentLogger, createLogger } from '../log';
import { childEntry } from '../scripts/childBundle';
import { MANIFEST_STALE, ScriptHost } from '../scripts/host';
import { bars, golden, makeHost, manifestOf } from '../scripts/test-helpers';
import { UserSeries } from '../scripts/userSeries';
import { FakeApi, FakeClock, harness, makeAlert, minuteBars, BAR_T, until } from '../test-utils';
import type { Harness } from '../test-utils';
import type { ScreenerSeries, ScreenerValue, ScreenerWork } from './protocol';
import {
  createScreenerWorker,
  MISSING_ROUTE_MS,
  POLL_MS,
  screenerHostOptions,
  type ScreenerWorker,
  type ScreenerWorkerDeps,
} from './worker';

const DAY = 86_400;
const CTX = { timezone: 'America/New_York', session: null, intervalSeconds: DAY } as const;

let api: FakeApi | null = null;
let worker: ScreenerWorker | null = null;
let h: Harness | null = null;

afterEach(async () => {
  await worker?.stop();
  worker = null;
  if (h) {
    await h.stop();
    await h.api.close();
    h = null;
    api = null;
  }
  await api?.close();
  api = null;
});

function series(n: number, seed: number): ScreenerSeries {
  const c = bars(n, seed, 1_600_000_000, DAY);
  return {
    time: [...c.time],
    open: [...c.open],
    high: [...c.high],
    low: [...c.low],
    close: [...c.close],
    volume: [...c.volume],
  };
}

interface Opts {
  inProcess?: boolean;
  env?: Record<string, string>;
  columnMs?: number;
  log?: string[];
  clock?: FakeClock;
}

async function setup(o: Opts = {}) {
  api = h ? h.api : new FakeApi();
  if (!h) await api.listen();
  const clock = o.clock ?? new FakeClock(1_800_000_000_000);
  const config = loadConfig({ API_URL: api.url, ALERTS_INTERNAL_TOKEN: 'tok', ...o.env });
  const log = o.log ? createLogger('debug', (l) => void o.log!.push(l)) : silentLogger;
  const hosts: ScriptHost[] = [];
  const createHost = async () => {
    const opts = screenerHostOptions(config, clock, log);
    const host =
      o.inProcess === false
        ? await ScriptHost.createIsolated({
            ...opts,
            process: {
              entry: childEntry,
              processMb: config.screenerProcessMb,
              restartMinMs: 50,
              restartMaxMs: 400,
            },
          })
        : await ScriptHost.create(opts);
    hosts.push(host);
    return host;
  };
  const deps: ScreenerWorkerDeps = {
    api: new ApiClient({ baseUrl: api.url, token: 'tok', attempts: 1 }),
    clock,
    config,
    log,
    createHost,
    ...(o.columnMs !== undefined ? { columnMs: o.columnMs } : {}),
  };
  worker = createScreenerWorker(deps);
  return { api, clock, worker, hosts };
}

let seq = 0;
function work(source: string, symbols: string[], over: Partial<ScreenerWork> = {}): ScreenerWork {
  seq++;
  const scriptId = over.scriptId ?? 'sma';
  const manifest = 'manifest' in over ? over.manifest : manifestOf(scriptId, source);
  return {
    columnId: `col${seq}`,
    ownerId: 'u1',
    key: `key${seq}`,
    scriptId,
    revision: 1,
    source,
    inputs: {},
    output: 'ma',
    symbols,
    asOf: '2026-12-21',
    ...over,
    manifest,
  };
}

/** A script whose body is `step`, with one plot `ma`. */
const script = (step: string, extra = '', setup = '') => `${extra}
defineIndicator({
  id: 's', name: 'S', shortName: 'S', category: 'momentum', overlay: true,
  inputs: {},
  outputs: [{ type: 'plot', id: 'ma', title: 'MA', kind: 'line', color: '#6e9bd6' }],
  setup({ ta }) { ${setup} return (c) => { ${step} }; },
});`;

const CLOSE = script(`c.set('ma', c.close[c.i]);`);

function fill(a: FakeApi, symbols: string[], n = 120): void {
  symbols.forEach((s, i) => (a.screenerSeries[s] = series(n, i + 1)));
}

/** The values posted for a column, by symbol. */
function posted(a: FakeApi, w: ScreenerWork): Record<string, ScreenerValue> {
  return Object.fromEntries(
    a.screenerResults
      .filter((r) => r.columnId === w.columnId)
      .flatMap((r) => r.values)
      .map((v) => [v.symbol, v]),
  );
}
const final = (a: FakeApi, w: ScreenerWork) =>
  a.screenerResults.find((r) => r.columnId === w.columnId && r.done);

describe('screener script columns', () => {
  it.each([
    { id: 'sma', builtin: 'sma', output: 'ma', inputs: { length: 20, source: 'close' } },
    { id: 'rsi', builtin: 'rsi', output: 'rsi', inputs: {} },
  ])('$id equals the built-in on the same bars', async ({ id, builtin, output, inputs }) => {
    const { api: a, worker: w } = await setup();
    const symbols = ['AAA', 'BBB', 'NONE', 'SHORT'];
    fill(a, ['AAA', 'BBB'], 450);
    a.screenerSeries['SHORT'] = series(3, 9);
    const item = work(golden(id), symbols, { scriptId: id, output, inputs });
    a.screenerQueue = [item];
    await w.runQueue();
    const got = posted(a, item);
    for (const s of ['AAA', 'BBB']) {
      const src = a.screenerSeries[s]!;
      const rt = new IndicatorRuntime({ context: CTX });
      rt.add({ id: 'b', type: builtin, inputs });
      rt.setBars(src);
      const res = rt.result('b')!.values[output]!;
      expect(got[s]!.value).toBeCloseTo(res[449]!, 9);
      expect(got[s]!.prev).toBeCloseTo(res[448]!, 9);
    }
    // No bars: empty and not a failure. Too few bars: non-finite, counted.
    expect(got['NONE']).toEqual({ symbol: 'NONE', value: null, prev: null });
    expect(got['SHORT']).toEqual({ symbol: 'SHORT', value: null, prev: null });
    expect(final(a, item)).toMatchObject({ ownerId: 'u1', key: item.key, failed: 1, error: null });
    expect(a.screenerBarsCalls[0]).toMatchObject({ asOf: '2026-12-21', token: 'tok' });
  });

  it('no symbol with bars is an error, not a column of empty values', async () => {
    const { api: a, worker: w } = await setup();
    fill(a, ['A'], 10);
    const none = work(CLOSE, ['X', 'Y']);
    const some = work(CLOSE, ['X', 'A']);
    a.screenerQueue = [none, some];
    await w.runQueue();
    expect(final(a, none)).toMatchObject({
      values: [],
      failed: 0,
      error: 'no daily prices are stored yet',
    });
    expect(final(a, some)).toMatchObject({ failed: 0, error: null });
    expect(posted(a, some)['X']).toEqual({ symbol: 'X', value: null, prev: null });
    expect(posted(a, some)['A']!.value).toBe(a.screenerSeries['A']!.close[9]);
  });

  it('batches bars by 25 and results by 200, two columns in sequence', async () => {
    const { api: a, worker: w, hosts } = await setup();
    const symbols = Array.from({ length: 230 }, (_, i) => `S${i}`);
    fill(a, symbols, 30);
    const one = work(CLOSE, symbols);
    const two = work(CLOSE, ['S1']);
    a.screenerQueue = [one, two];
    await w.runQueue();
    expect(a.screenerBarsCalls.map((c) => c.symbols.length).slice(0, 10)).toEqual([
      ...Array(9).fill(25),
      5,
    ]);
    const sent = a.screenerResults.filter((r) => r.columnId === one.columnId);
    expect(sent.map((r) => [r.values.length, r.done])).toEqual([
      [200, false],
      [30, true],
    ]);
    expect(final(a, two)).toMatchObject({ error: null, failed: 0 });
    expect(hosts).toHaveLength(1); // one script process for the queue
  });

  it('an endless loop: symbols are null, the fifth ends the run', async () => {
    const { api: a, worker: w } = await setup();
    const symbols = ['A', 'B', 'C', 'D', 'E', 'F'];
    fill(a, symbols, 10);
    const item = work(script(`while (true) {}`), symbols);
    a.screenerQueue = [item];
    await w.runQueue();
    expect(final(a, item)).toMatchObject({ failed: 5, done: true });
    expect(final(a, item)!.error).toContain('5 symbols ran out of time');
    expect(a.screenerBarsCalls).toHaveLength(1);
  }, 30_000);

  it('one slow symbol: the run goes on with a fresh isolate', async () => {
    const { api: a, worker: w } = await setup();
    fill(a, ['A', 'B', 'C'], 10);
    a.screenerSeries['B']!.close[0] = 7777;
    const item = work(script(`if (c.close[c.i] === 7777) for (;;) {} c.set('ma', c.i);`), [
      'A',
      'B',
      'C',
    ]);
    a.screenerQueue = [item];
    await w.runQueue();
    expect(posted(a, item)['A']!.value).toBe(9);
    expect(posted(a, item)['B']!.value).toBeNull();
    expect(posted(a, item)['C']).toEqual({ symbol: 'C', value: 9, prev: 8 });
    expect(final(a, item)).toMatchObject({ failed: 1, error: null });
  }, 20_000);

  it('a throw on one symbol only', async () => {
    const { api: a, worker: w } = await setup();
    fill(a, ['A', 'B', 'C'], 10);
    a.screenerSeries['B']!.close[5] = 7777;
    const item = work(script(`if (c.close[c.i] === 7777) throw new Error('no'); c.set('ma', 1);`), [
      'A',
      'B',
      'C',
    ]);
    a.screenerQueue = [item];
    await w.runQueue();
    expect(Object.values(posted(a, item)).map((v) => v.value)).toEqual([1, null, 1]);
    expect(final(a, item)).toMatchObject({ failed: 1, error: null });
  });

  it('out of memory ends the column; the next one runs', async () => {
    const { api: a, worker: w } = await setup({ inProcess: false });
    fill(a, ['A', 'B'], 10);
    const oom = work(
      script(`const x = []; for (;;) x.push(new Array(100000).fill(c.i));`),
      ['A', 'B'],
      { scriptId: 'oom' },
    );
    const ok = work(CLOSE, ['A']);
    a.screenerQueue = [oom, ok];
    await w.runQueue();
    expect(final(a, oom)!.error).toMatch(/memory/);
    expect(final(a, ok)).toMatchObject({ error: null, failed: 0 });
    expect(posted(a, ok)['A']!.value).toBe(a.screenerSeries['A']!.close[9]);
  }, 60_000);

  it.each([
    [
      'a counter in a top-level variable',
      script(`if (c.i === 79) seen++; c.set('ma', seen);`, 'let seen = 0;'),
      /differs between a full recompute and live updates.*keep state in ta, see Check/,
    ],
    [
      'a value cached from the first symbol (Check passes it)',
      script(
        `if (first === undefined) first = c.close[0]; c.set('ma', c.close[c.i] - first);`,
        'let first;',
      ),
      /depend on which symbols ran before: keep state in ta, see Check/,
    ],
  ])('refuses state that leaks: %s', async (_name, source, message) => {
    const { api: a, worker: w } = await setup();
    fill(a, ['A', 'B', 'C'], 80);
    const item = work(source, ['A', 'B', 'C']);
    a.screenerQueue = [item];
    await w.runQueue();
    expect(final(a, item)!.error).toMatch(message);
    expect(final(a, item)!.values).toEqual([]);
  });

  it('refuses a leak on series too short for Check', async () => {
    const { api: a, worker: w } = await setup();
    fill(a, ['A', 'B'], 10);
    const item = work(script(`if (c.i === 9) seen++; c.set('ma', seen);`, 'let seen = 0;'), [
      'A',
      'B',
    ]);
    a.screenerQueue = [item];
    await w.runQueue();
    expect(final(a, item)!.error).toMatch(/keep state in ta/);
  });

  it('a constant lookup table kept between symbols passes', async () => {
    const { api: a, worker: w } = await setup();
    fill(a, ['A', 'B', 'C'], 80);
    const item = work(
      script(`table ??= [2, 3, 5]; c.set('ma', c.close[c.i] * table[c.i % 3]);`, 'let table;'),
      ['A', 'B', 'C'],
    );
    a.screenerQueue = [item];
    await w.runQueue();
    expect(final(a, item)).toMatchObject({ error: null, failed: 0 });
    expect(posted(a, item)['C']!.value).toBe(a.screenerSeries['C']!.close[79]! * 3);
  });

  it('Check gets the load limit, not the 2 s of a symbol', async () => {
    const { api: a, worker: w } = await setup();
    fill(a, ['A'], 80);
    // About 1.5 s per compute: within the symbol limit, while Check computes the series twice.
    const item = work(
      script(
        `if (c.i === 0) { const t = Date.now(); while (Date.now() - t < 1500); } c.set('ma', 1);`,
      ),
      ['A'],
    );
    a.screenerQueue = [item];
    await w.runQueue();
    expect(final(a, item)).toMatchObject({ error: null, failed: 0 });
  }, 30_000);

  it("anchors calendar periods in each symbol's own timezone, as alerts do", async () => {
    const { api: a, worker: w } = await setup();
    // Daily bars at 00:00 UTC ending 2026-12-01: a new month in UTC, still November in New York.
    const end = Date.UTC(2026, 11, 1) / 1000;
    const base = bars(80, 3, end - 79 * DAY, DAY);
    const rows = {
      time: [...base.time],
      open: [...base.open],
      high: [...base.high],
      low: [...base.low],
      close: [...base.close],
      volume: [...base.volume],
    };
    a.screenerSeries = {
      CRYPTO: { ...rows, timezone: 'UTC' },
      STOCK: { ...rows, timezone: 'America/New_York' },
      BAD: { ...rows, timezone: 'Mars/Olympus' },
      NONE: rows,
    };
    const source = script(
      `const month = (i) => calendarPeriod(c.time[i], 'month', c.env.timezone, c.env.session);
       let j = c.i;
       while (j > 0 && month(j - 1) === month(c.i)) j--;
       c.set('ma', c.close[c.i] - c.close[j]);`,
    );
    const item = work(source, ['CRYPTO', 'STOCK', 'BAD', 'NONE']);
    a.screenerQueue = [item];
    await w.runQueue();
    const got = posted(a, item);
    expect(final(a, item)).toMatchObject({ error: null, failed: 0 });
    expect(got['CRYPTO']!.value).toBe(0);
    expect(got['STOCK']!.value).not.toBe(0);
    expect(got['BAD']!.value).toBe(got['STOCK']!.value);
    expect(got['NONE']!.value).toBe(got['STOCK']!.value);

    const { host } = await makeHost();
    try {
      host.setScripts([{ id: 'sma', source, revision: 1 }]);
      for (const [symbol, timezone] of [
        ['CRYPTO', 'UTC'],
        ['STOCK', 'America/New_York'],
      ] as const) {
        const us = new UserSeries(`${symbol}|1D|0`, host, {
          columns: () => base,
          context: () => ({ timezone, session: null, intervalSeconds: DAY }),
          time: (i) => base.time[i]!,
          length: () => 80,
        });
        await us.add([{ hash: symbol, type: 'user:sma', inputs: {} }]);
        expect(us.error(symbol)).toBeNull();
        expect(got[symbol]!.value).toBe(us.value(symbol, 'ma', 79));
        expect(got[symbol]!.prev).toBe(us.value(symbol, 'ma', 78));
      }
    } finally {
      host.dispose();
    }
  });

  it("starts a midnight-wrapping session's day at its open, as alerts do", async () => {
    const { api: a, worker: w } = await setup();
    // Daily bars at 23:00 New York, the last one on 30 November: the next trading day of a
    // futures session that opens at 18:00, so already December there.
    const end = Date.UTC(2026, 11, 1, 4) / 1000;
    const base = bars(80, 3, end - 79 * DAY, DAY);
    const rows = {
      time: [...base.time],
      open: [...base.open],
      high: [...base.high],
      low: [...base.low],
      close: [...base.close],
      volume: [...base.volume],
      timezone: 'America/New_York',
    };
    a.screenerSeries = {
      FUT: { ...rows, session: '1800-1700' },
      STOCK: { ...rows, session: '0930-1600' },
      BAD: { ...rows, session: 'always' },
      NONE: rows,
    };
    const source = script(
      `const month = (i) => calendarPeriod(c.time[i], 'month', c.env.timezone, c.env.session);
       let j = c.i;
       while (j > 0 && month(j - 1) === month(c.i)) j--;
       c.set('ma', c.close[c.i] - c.close[j]);`,
    );
    const item = work(source, ['FUT', 'STOCK', 'BAD', 'NONE']);
    a.screenerQueue = [item];
    await w.runQueue();
    const got = posted(a, item);
    expect(final(a, item)).toMatchObject({ error: null, failed: 0 });
    expect(got['FUT']!.value).toBe(0);
    expect(got['STOCK']!.value).not.toBe(0);
    expect(got['BAD']!.value).toBe(got['STOCK']!.value);
    expect(got['NONE']!.value).toBe(got['STOCK']!.value);

    const { host } = await makeHost();
    try {
      host.setScripts([{ id: 'sma', source, revision: 1 }]);
      const us = new UserSeries('FUT|1D|0', host, {
        columns: () => base,
        context: () => ({
          timezone: 'America/New_York',
          session: '1800-1700',
          intervalSeconds: DAY,
        }),
        time: (i) => base.time[i]!,
        length: () => 80,
      });
      await us.add([{ hash: 'h', type: 'user:sma', inputs: {} }]);
      expect(us.error('h')).toBeNull();
      expect(got['FUT']!.value).toBe(us.value('h', 'ma', 79));
      expect(got['FUT']!.prev).toBe(us.value('h', 'ma', 78));
    } finally {
      host.dispose();
    }
  });

  it.each([422, 500])('results refused with %i: reported once, not recomputed', async (status) => {
    const { api: a, worker: w } = await setup();
    fill(a, ['A'], 10);
    a.screenerQueue = [work(CLOSE, ['A'])];
    a.screenerResultFails = [status];
    await w.runQueue();
    expect(a.screenerPosts).toHaveLength(2);
    expect(a.screenerPosts[1]).toMatchObject({ values: [], done: true });
    expect(a.screenerPosts[1]!.error).toBe('the results could not be stored: refused');
    expect(a.screenerBarsCalls).toHaveLength(1);
  });

  it('results and the error report both refused: left alone', async () => {
    const lines: string[] = [];
    const { api: a, worker: w } = await setup({ log: lines });
    fill(a, ['A'], 10);
    a.screenerQueue = [work(CLOSE, ['A'])];
    a.screenerResultFails = [422, 422];
    await w.runQueue();
    expect(a.screenerPosts).toHaveLength(2);
    expect(a.screenerWorkCalls).toBe(1);
    expect(lines.some((l) => l.includes('could not report a screener column'))).toBe(true);
  });

  it('strips control characters from the error and caps it', async () => {
    const { api: a, worker: w } = await setup();
    fill(a, ['A'], 80);
    const item = work(
      script(
        `seen++; if (seen > 80) throw new Error('a\\u0000b\\nc\\ud800' + 'x'.repeat(2000));
         c.set('ma', 1);`,
        'let seen = 0;',
      ),
      ['A'],
    );
    a.screenerQueue = [item];
    await w.runQueue();
    const error = final(a, item)!.error!;
    expect(error).toContain('a b c ');
    expect(error).not.toMatch(/[\p{Cc}\p{Cs}]/u);
    expect([...error].length).toBeLessThanOrEqual(500);
  });

  it('409 mid-run drops the column quietly and takes the next one', async () => {
    const lines: string[] = [];
    const { api: a, worker: w } = await setup({ log: lines });
    const symbols = Array.from({ length: 450 }, (_, i) => `S${i}`);
    fill(a, symbols, 10);
    const old = work(CLOSE, symbols);
    const next = work(CLOSE, ['S1']);
    a.screenerQueue = [old, next];
    a.screenerStale.add(old.key);
    await w.runQueue();
    expect(a.screenerBarsCalls).toHaveLength(8 + 1); // 8 batches to the refused post, then the next column
    expect(final(a, old)).toBeUndefined();
    expect(final(a, next)).toMatchObject({ error: null });
    expect(lines.filter((l) => /"level":"(warn|error)"/.test(l))).toEqual([]);
  });

  it.each([
    ['repaints', { manifest: { ...manifestOf('sma', CLOSE), repaints: true } }, /repainting/],
    ['no manifest', { manifest: null }, /no saved manifest/],
    ['not a plot', { output: 'nope' }, /not a plot/],
    ['unknown input', { inputs: { length: 3 } }, /inputs changed/],
  ] as [string, Partial<ScreenerWork>, RegExp][])('refuses: %s', async (_name, over, message) => {
    const { api: a, worker: w, hosts } = await setup();
    const item = work(CLOSE, ['A'], over);
    a.screenerQueue = [item];
    await w.runQueue();
    expect(final(a, item)!.error).toMatch(message);
    expect(hosts).toHaveLength(0);
  });

  it('refuses a stale manifest after compiling', async () => {
    const { api: a, worker: w } = await setup();
    fill(a, ['A'], 10);
    const item = work(CLOSE, ['A'], { manifest: manifestOf('sma', golden('sma')) });
    a.screenerQueue = [item];
    await w.runQueue();
    expect(final(a, item)!.error).toBe(MANIFEST_STALE);
    expect(a.screenerBarsCalls).toHaveLength(0);
  });

  it('stops at the column time limit', async () => {
    const clock = new FakeClock(1_800_000_000_000);
    const { api: a, worker: w } = await setup({ clock, columnMs: 1000 });
    fill(a, ['A'], 10);
    let open!: () => void;
    a.screenerBarsGate = new Promise((r) => (open = r));
    const item = work(CLOSE, ['A']);
    a.screenerQueue = [item];
    const run = w.runQueue();
    await until(() => a.screenerBarsCalls.length === 1);
    await clock.advance(1500);
    open();
    await run;
    expect(final(a, item)!.error).toBe('the run took longer than 1 s');
  });

  it('hostile results never leave the service', async () => {
    const { api: a, worker: w } = await setup();
    fill(a, ['A', 'B'], 10);
    const item = work(
      script(
        `c.set('ma', c.i === 9 ? Infinity : 'x');`,
        `Math.min = () => -5; Float64Array.prototype.slice = () => ({ length: 1e9 });
         Object.prototype.toJSON = () => 'spoof';`,
      ),
      ['A', 'B'],
      // Not compiled here: the script's top level would change this process's builtins.
      { manifest: manifestOf('sma', CLOSE) },
    );
    a.screenerQueue = [item];
    await w.runQueue();
    for (const v of Object.values(posted(a, item)))
      expect(v).toMatchObject({ value: null, prev: null });
    expect(final(a, item)!.done).toBe(true);
  });

  it('backs off on an API without the routes, and says so once', async () => {
    const lines: string[] = [];
    const clock = new FakeClock(1_800_000_000_000);
    const { api: a, worker: w } = await setup({ clock, log: lines });
    a.screenerMissing = true;
    w.start();
    await clock.advance(1);
    await until(() => a.screenerWorkCalls === 1 && lines.length === 1);
    await new Promise((r) => setTimeout(r, 20));
    await clock.advance(POLL_MS * 3);
    expect(a.screenerWorkCalls).toBe(1);
    await clock.advance(MISSING_ROUTE_MS);
    await until(() => a.screenerWorkCalls === 2);
    expect(lines).toHaveLength(1);
  });

  it('polls every 30 s', async () => {
    const clock = new FakeClock(1_800_000_000_000);
    const { api: a, worker: w } = await setup({ clock });
    w.start();
    await clock.advance(1);
    await until(() => a.screenerWorkCalls === 1);
    await new Promise((r) => setTimeout(r, 20));
    await clock.advance(POLL_MS);
    await until(() => a.screenerWorkCalls === 2);
  });

  it('shutdown mid-run kills the script and posts nothing more', async () => {
    const { api: a, worker: w } = await setup({ inProcess: false });
    fill(a, ['A', 'B', 'C', 'D'], 10);
    a.screenerQueue = [work(script(`while (true) {}`), ['A', 'B', 'C', 'D'])];
    const run = w.runQueue();
    await until(() => a.screenerBarsCalls.length === 1, 'bars', 10_000);
    const started = Date.now();
    await w.stop();
    expect(Date.now() - started).toBeLessThan(1500);
    await run;
    expect(a.screenerResults).toHaveLength(0);
    await w.runQueue();
    expect(a.screenerWorkCalls).toBe(1);
  }, 30_000);

  it('the alerts on the same script go on while the screener run faults', async () => {
    h = await harness({ scriptProcess: true });
    const source = script(`
      if (c.close[c.i] === 7777) { const x = []; for (;;) x.push(new Array(100000).fill(1)); }
      c.set('ma', c.close[c.i]);`);
    const spec: AlertSpec = {
      schemaVersion: 1,
      left: {
        kind: 'indicator',
        ref: {
          instances: [{ id: 'i1', type: 'user:sma', inputs: {} }],
          instanceId: 'i1',
          outputId: 'ma',
          title: 'S',
        },
      },
      condition: { op: 'crossingUp', right: { kind: 'value', value: 100 } },
      trigger: 'everyTime',
    };
    h.api.userScripts = [
      {
        id: 'sma',
        name: 'S',
        source,
        manifest: manifestOf('sma', source),
        apiVersion: 1,
        revision: 1,
      },
    ];
    h.api.alerts = [makeAlert({ spec })];
    h.feed.setBars('TEST', '1m', minuteBars(BAR_T, [98, 99, 99]));
    await h.start();
    const { api: a, worker: w } = await setup({ inProcess: false });
    fill(a, ['A'], 10);
    a.screenerSeries['A']!.close[3] = 7777;
    const item = work(source, ['A']);
    a.screenerQueue = [item];
    const run = w.runQueue();
    h.feed.emit('TEST', 1, minuteBars(BAR_T, [101])[0]!);
    await h.service.whenIdle();
    await run;
    await until(() => a.fires.length === 1, 'fire', 10_000);
    expect(final(a, item)!.error ?? `failed ${final(a, item)!.failed}`).toMatch(
      /memory|failed|run/,
    );
    expect(h.scripts.hold('sma')).toBeNull();
    expect(a.statuses).toEqual([]);
  }, 60_000);
});
