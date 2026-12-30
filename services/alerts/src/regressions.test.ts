import { afterEach, describe, expect, it } from 'vitest';
import type { AlertSpec } from '@tickerglass/alerts';
import { FeedError } from '@tickerglass/engine/node';
import {
  BAR_T,
  bar,
  harness,
  INFO,
  makeAlert,
  minuteBars,
  NOW_S,
  settle,
  until,
  type Harness,
} from './test-utils';

let h: Harness | null = null;
afterEach(async () => {
  if (h) {
    await h.stop();
    await h.api.close();
    h = null;
  }
});

const price = (value: number, trigger: AlertSpec['trigger'] = 'everyTime'): AlertSpec => ({
  schemaVersion: 1,
  left: { kind: 'price', field: 'close' },
  condition: { op: 'greater', right: { kind: 'value', value } },
  trigger,
});

const drawingSpec: AlertSpec = {
  schemaVersion: 1,
  left: { kind: 'price', field: 'close' },
  condition: {
    op: 'greater',
    right: { kind: 'drawing', drawingId: 'd1', part: 'line', scale: 'linear' },
  },
  trigger: 'everyTime',
};
const hline = (price: number, time = BAR_T - 600) => ({
  id: 'd1',
  symbol: 'TEST',
  data: { id: 'd1', type: 'horizontal-line', points: [{ time, price }], style: {} },
});

async function setup(
  alerts = [makeAlert()],
  closes = [98, 99, 99],
  env: Record<string, string> = {},
): Promise<Harness> {
  h = await harness({ env });
  h.api.alerts = alerts;
  h.feed.setBars('TEST', '1m', minuteBars(BAR_T, closes));
  await h.start();
  return h;
}

const tick = async (p: number, t = BAR_T) => {
  h!.feed.emit('TEST', 1, bar(t, p));
  await h!.service.whenIdle();
};

// Private hooks of Series used to reproduce timing-dependent paths deterministically.
interface SeriesPrivate {
  closeBar(barTime: number, at: number): Promise<void>;
  runnerFailure(r: unknown, err: unknown): void;
  chain: Promise<void>;
  polling: boolean;
  serial(fn: () => Promise<void> | void, onSkip?: () => void): void;
  load(): Promise<void>;
}

describe('review regressions', () => {
  it('#1 a deleted drawing (listed only in `deleted`) puts the alert into error', async () => {
    h = await harness();
    h.api.alerts = [makeAlert({ spec: drawingSpec, drawingId: 'd1' })];
    h.api.drawings = [hline(100)];
    h.feed.setBars('TEST', '1m', minuteBars(BAR_T, [98, 99, 99]));
    await h.start();
    expect(h.api.statuses).toHaveLength(0);
    h.api.drawings = [];
    h.control.drawingsChanged([], ['d1']);
    await until(() => h!.api.statuses.length === 1, 'error status');
    expect(h.api.statuses[0]!.body).toMatchObject({ status: 'error', reason: 'drawing not found' });
  });

  it('#2 shutdown persists unsent fires; the next start re-sends them with the same fireId', async () => {
    await setup();
    h!.api.fireScript = Array.from({ length: 20 }, () => ({ status: 0, drop: true }));
    await tick(101);
    await h!.clock.advance(100);
    expect(h!.api.fires).toHaveLength(0);
    expect(h!.service.fires.pending).toBe(1);
    const stopping = h!.service.stop();
    await h!.clock.advance(4500);
    await stopping;
    const rows = h!.api.putStates.at(-1)!;
    const pending = rows.find((r) => r.alertId === 'a1')?.state.pendingFires;
    expect(pending).toHaveLength(1);
    const fireId = pending![0]!.body.fireId;

    h!.api.fireScript = [];
    await h!.restart();
    await until(() => h!.api.fires.length === 1, 're-sent fire');
    expect(h!.api.fires[0]!.body.fireId).toBe(fireId);
  });

  it('#2 shutdown waits for in-flight fires instead of dropping them', async () => {
    await setup();
    await tick(101);
    await h!.service.stop();
    expect(h!.api.fires).toHaveLength(1);
  });

  it('#2 persisted pendingFires stay bounded (count and size)', async () => {
    await setup();
    h!.api.fireScript = Array.from({ length: 200 }, () => ({ status: 0, drop: true }));
    for (let k = 0; k < 40; k++)
      h!.service.fires.enqueue({
        alertId: 'a1',
        revision: 1,
        body: { fireId: `f${k}`, revision: 1, message: 'x'.repeat(600) } as never,
      });
    await h!.clock.advance(100);
    expect(h!.service.fires.pending).toBeGreaterThan(20);
    const stopping = h!.service.stop();
    await h!.clock.advance(4500);
    await stopping;
    const st = h!.api.putStates.at(-1)!.find((r) => r.alertId === 'a1')!.state;
    expect(st.pendingFires!.length).toBeLessThanOrEqual(20);
    expect(JSON.stringify(st).length).toBeLessThan(12 * 1024);
  });

  it('#4 the periodic resync and a reconnect refetch drawings', async () => {
    h = await harness();
    h.api.alerts = [makeAlert({ spec: drawingSpec, drawingId: 'd1' })];
    h.api.drawings = [hline(100)];
    h.feed.setBars('TEST', '1m', minuteBars(BAR_T, [98, 99, 99]));
    await h.start();
    h.api.drawings = [hline(120)];
    h.control.connection(false);
    h.control.connection(true);
    await h.service.whenIdle();
    await tick(130);
    await until(() => h!.api.fires.length >= 1, 'fire at the moved level');
    expect(h.api.fires.at(-1)!.body.values.y).toBe(120);
    h.api.drawings = [hline(140)];
    await h.clock.advance(60_000);
    await h.service.whenIdle();
    await tick(150);
    await until(() => h!.api.fires.at(-1)!.body.values.y === 140, 'periodic refetch');
  });

  const avwap = (anchor: number): AlertSpec => ({
    schemaVersion: 1,
    left: {
      kind: 'indicator',
      ref: {
        instances: [{ id: 'v', type: 'anchored-vwap', inputs: { anchor, source: 'close' } }],
        instanceId: 'v',
        outputId: 'vwap',
        title: 'AVWAP',
      },
    },
    condition: { op: 'greater', right: { kind: 'value', value: 1e9 } },
    trigger: 'everyTime',
  });

  it('#5 an anchored-VWAP anchor extends the history load', async () => {
    await setup([makeAlert({ spec: avwap(BAR_T - 3000 * 60) })], [98, 99, 99]);
    expect(h!.feed.getBarsCalls[0]!.limit).toBe(5000);
    h!.feed.getBarsCalls.length = 0;
    await h!.stop();
    await h!.api.close();
    h = null;
    await setup([makeAlert({ spec: price(1e9) })]);
    expect(h!.feed.getBarsCalls[0]!.limit).toBeLessThan(5000);
  });

  it('#6 a drawing moved before the loaded history reloads further back', async () => {
    h = await harness();
    h.api.alerts = [makeAlert({ spec: drawingSpec, drawingId: 'd1' })];
    h.api.drawings = [hline(100)];
    h.feed.setBars(
      'TEST',
      '1m',
      minuteBars(
        BAR_T,
        Array.from({ length: 7000 }, () => 99),
      ),
    );
    await h.start();
    const s = h.service.series()[0]!;
    expect(s.length).toBe(5000);
    h.api.drawings = [hline(100, BAR_T - 6000 * 60)];
    h.control.drawingsChanged(['d1']);
    await h.service.whenIdle();
    await until(() => s.length > 6000, 'extended history');
  });

  it('#7 a fired once alert does not fire again after the series reloads', async () => {
    await setup([makeAlert({ spec: price(100, 'once') })], [98, 99, 99]);
    await tick(101);
    await until(() => h!.api.fires.length === 1, 'once fire');
    const s = h!.service.series()[0]!;
    const runner = [...s.runners.values()][0]!;
    expect(runner.done).toBe(true);
    // A history reload re-seeds every runner of the series.
    (s as unknown as { serial(fn: () => Promise<void>): void }).serial(() =>
      (s as unknown as { load(): Promise<void> }).load(),
    );
    await s.whenIdle();
    expect(runner.done).toBe(true);
    await tick(105);
    await h!.service.whenIdle();
    expect(h!.api.fires).toHaveLength(1);
  });

  it('#11 closeBar resolves the bar by time, not by a stale index', async () => {
    await setup(
      [makeAlert({ spec: price(100, 'oncePerBarClose'), updatedAt: '2026-01-01T00:00:00Z' })],
      [98, 99, 101],
    );
    const s = h!.service.series()[0]! as unknown as SeriesPrivate & { whenIdle(): Promise<void> };
    await s.closeBar(BAR_T, (BAR_T + 120) * 1000);
    await until(() => h!.api.fires.length === 1, 'close fire');
    expect(h!.api.fires[0]!.body.barTime).toBe(BAR_T);
  });

  it('#12 unexpected evaluation errors retry and only escalate after 5 in a row', async () => {
    await setup();
    const s = h!.service.series()[0]! as unknown as SeriesPrivate;
    const r = [...h!.service.series()[0]!.runners.values()][0]!;
    for (let i = 0; i < 4; i++) s.runnerFailure(r, new Error('boom'));
    await h!.service.whenIdle();
    expect(h!.api.statuses).toHaveLength(0);
    expect(h!.service.series()[0]!.runners.has('a1')).toBe(true);
    expect(r.blockedUntil).toBeGreaterThan(h!.clock.now());
    s.runnerFailure(r, new Error('boom'));
    await until(() => h!.api.statuses.length === 1, 'escalation');
    expect(h!.api.statuses[0]!.body).toMatchObject({ status: 'error' });
  });

  it('#15 timeframe subscriptions are released when their alert is removed', async () => {
    const pivots: AlertSpec = {
      schemaVersion: 1,
      left: {
        kind: 'indicator',
        ref: {
          instances: [{ id: 'p', type: 'pivot-points', inputs: { timeframe: '1h' } }],
          instanceId: 'p',
          outputId: 'p',
          title: 'Pivots',
        },
      },
      condition: { op: 'greater', right: { kind: 'value', value: 1e9 } },
      trigger: 'everyTime',
    };
    h = await harness();
    h.api.alerts = [makeAlert({ id: 'a1' }), makeAlert({ id: 'a2', spec: pivots })];
    h.feed.setBars('TEST', '1m', minuteBars(BAR_T, [98, 99, 99]));
    h.feed.setBars(
      'TEST',
      '1h',
      minuteBars(BAR_T, [98, 99, 99]).map((b) => ({
        ...b,
        time: b.time - (b.time % 3600) - (3600 * (BAR_T - b.time)) / 60,
      })),
    );
    await h.start();
    expect(h.feed.subscriptions).toBe(2);
    h.api.alerts = [h.api.alerts[0]!];
    h.control.alertsChanged([], ['a2']);
    await until(() => h!.service.series()[0]?.runners.size === 1, 'a2 removed');
    expect(h.feed.subscriptions).toBe(1);
  });

  it('#16 lastError clears once a retried fire succeeds', async () => {
    await setup();
    h!.api.fireScript = [{ status: 500 }, { status: 500 }];
    await tick(101);
    await h!.clock.advance(1500);
    await h!.clock.advance(60_000);
    await until(() => h!.api.fires.length === 1, 'retried fire');
    await h!.clock.advance(60_000);
    const hb = h!.api.heartbeats.at(-1) as { lastError: string | null };
    expect(hb.lastError).toBeNull();
  });

  it('#17 a poll skipped by a queued reload does not leave the series unable to poll', async () => {
    await setup([makeAlert()], [98, 99, 99], { ALERTS_POLL_MS: '5000' });
    const polls = () => h!.feed.getBarsCalls.filter((c) => c.limit === 3).length;
    h!.feed.setLive('reconnecting');
    await h!.clock.advance(30_000);
    await until(() => polls() > 0, 'first poll');
    const s = h!.service.series()[0]! as unknown as SeriesPrivate;
    // A reload queued ahead of the next poll: it bumps the generation before the poll runs.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    s.chain = s.chain.then(() => gate);
    s.serial(() => s.load());
    await h!.clock.advance(6_000);
    expect(s.polling).toBe(true);
    release();
    await h!.service.whenIdle();
    expect(s.polling).toBe(false);
    const before = polls();
    await h!.clock.advance(12_000);
    await until(() => polls() > before, 'poll after the reload');
  });

  it('#18 an alert saved with a legacy indicator id attaches and runs', async () => {
    const legacy: AlertSpec = {
      schemaVersion: 1,
      left: {
        kind: 'indicator',
        ref: {
          instances: [{ id: 'r', type: 'relative-volume', inputs: { length: 2 } }],
          instanceId: 'r',
          outputId: 'rvol',
          title: 'RVol',
        },
      },
      condition: { op: 'greater', right: { kind: 'value', value: -1 } },
      trigger: 'everyTime',
    };
    await setup([makeAlert({ spec: legacy })], [98, 99, 99]);
    await h!.service.whenIdle();
    expect(h!.api.statuses).toHaveLength(0);
    const s = h!.service.series()[0]!;
    expect(s.state).toBe('ready');
    expect(s.runners.size).toBe(1);
  });

  it('#19 an alert added while the series is loading gets its indicator instances', async () => {
    const ind = (
      type: string,
      inputs: Record<string, unknown>,
      op: 'greater' | 'less',
      v: number,
    ) =>
      ({
        schemaVersion: 1,
        left: {
          kind: 'indicator',
          ref: {
            instances: [{ id: 'i', type, inputs }],
            instanceId: 'i',
            outputId: type === 'sma' ? 'ma' : 'p',
            title: type,
          },
        },
        condition: { op, right: { kind: 'value', value: v } },
        trigger: 'everyTime',
      }) as AlertSpec;
    h = await harness();
    const a1 = makeAlert({
      id: 'a1',
      spec: ind('pivot-points', { timeframe: '1h' }, 'greater', 1e9),
    });
    const a2 = makeAlert({
      id: 'a2',
      spec: ind('sma', { length: 2, source: 'close' }, 'greater', 0),
    });
    h.api.alerts = [a1];
    h.feed.setBars('TEST', '1m', minuteBars(BAR_T, [98, 99, 99]));
    h.feed.setBars(
      'TEST',
      '1h',
      minuteBars(BAR_T, [98, 99, 99]).map((b, i) => ({ ...b, time: BAR_T - (3 - i) * 3600 })),
    );
    // Hold the higher-timeframe fetch: buildRuntime already snapshotted the runners.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const getBars = h.feed.getBars.bind(h.feed);
    let held = false;
    h.feed.getBars = async (req) => {
      if (req.interval.unit === 'hour') {
        held = true;
        await gate;
      }
      return getBars(req);
    };
    const starting = h.start();
    await until(() => held, 'tf fetch');
    h.api.alerts = [a1, a2];
    h.control.alertsChanged(['a2']);
    await settle();
    expect(h.service.series()[0]!.state).toBe('loading');
    release();
    await starting;
    await h.service.whenIdle();
    await until(() => h!.api.fires.some((f) => f.id === 'a2'), 'a2 fire');
    expect(h.api.fires.find((f) => f.id === 'a2')!.body.values.x).toBeCloseTo(99, 10);
  });

  it('shutdown writes the state (queued fires included) before waiting for the fire queue', async () => {
    await setup();
    h!.api.fireScript = Array.from({ length: 20 }, () => ({ status: 500 }));
    await tick(101);
    await h!.clock.advance(100);
    expect(h!.service.fires.pending).toBe(1);
    h!.api.putStates.length = 0;
    const stopping = h!.service.stop();
    // The fire wait (4 s of the fake clock) has not elapsed: the state is already on its way.
    await until(
      () =>
        h!.api.putStates.some((rows) =>
          rows.some((r) => r.alertId === 'a1' && r.state.pendingFires?.length === 1),
        ),
      'early state write',
    );
    await h!.clock.advance(4500);
    await stopping;
  });

  it('shutdown stays within its budget when the API never answers the state write', async () => {
    await setup([makeAlert()], [98, 99, 99], { ALERTS_SHUTDOWN_MS: '10000' });
    let release!: () => void;
    h!.api.putStatesGate = new Promise<void>((r) => (release = r));
    try {
      let done = false;
      const stopping = h!.service.stop().then(() => (done = true));
      await h!.clock.advance(7_900);
      expect(done).toBe(false);
      await h!.clock.advance(200); // 10 s minus the 2 s left to the caller
      await stopping;
      expect(done).toBe(true);
    } finally {
      release();
    }
  });

  it('stop() during the wait for the API ends start()', async () => {
    h = await harness();
    h.api.healthFails = 1000;
    let started = false;
    const starting = h.service.start().then(() => (started = true));
    await h.clock.advance(100);
    await h.service.stop();
    await h.clock.advance(100);
    await starting;
    expect(started).toBe(true);
    // Nothing was registered after the stop: no heartbeat, no sync timers.
    const hb = h.api.heartbeats.length;
    await h.clock.advance(120_000);
    expect(h.api.heartbeats.length).toBe(hb);
  });

  it('stop() while start() loads does not register timers or the heartbeat afterwards', async () => {
    h = await harness();
    h.api.alerts = [makeAlert()];
    h.feed.setBars('TEST', '1m', minuteBars(BAR_T, [98, 99, 99]));
    let release!: () => void;
    h.feed.barsGate = new Promise<void>((r) => (release = r));
    const starting = h.service.start();
    await until(() => h!.feed.getBarsCalls.length > 0, 'history requested');
    const stopping = h.service.stop();
    release();
    await Promise.all([starting, stopping]);
    const hb = h.api.heartbeats.length;
    await h.clock.advance(120_000);
    expect(h.api.heartbeats.length).toBe(hb);
  });

  /** The provider is down for `outageMs`, then serves every minute bar up to the clock. */
  async function outage(
    outageMs: number,
  ): Promise<SeriesPrivate & { cols: { time: Float64Array } }> {
    await setup([makeAlert()], [98, 99, 99], { ALERTS_POLL_MS: '5000' });
    h!.feed.setLive('reconnecting');
    h!.feed.failBars = new FeedError('bad gateway', 502);
    await h!.clock.advance(outageMs);
    const end = BAR_T + Math.floor((NOW_S + outageMs / 1000 - BAR_T) / 60) * 60;
    const all: number[] = [];
    for (let t = BAR_T - 120; t <= end; t += 60) all.push(100 + (t % 7));
    h!.feed.setBars('TEST', '1m', minuteBars(end, all));
    h!.feed.failBars = null;
    await h!.clock.advance(10_000);
    await h!.service.whenIdle();
    return h!.service.series()[0]! as never;
  }
  const contiguous = (t: Float64Array) => {
    for (let i = 1; i < t.length; i++) if (t[i]! - t[i - 1]! !== 60) return false;
    return true;
  };

  it('a poll after a short outage fetches every missed bar (no hole)', async () => {
    const s = await outage(1_800_000);
    expect(Math.max(...h!.feed.getBarsCalls.map((c) => c.limit))).toBeGreaterThanOrEqual(30);
    expect(contiguous(s.cols.time)).toBe(true);
    expect(s.cols.time.length).toBeGreaterThan(30);
  });

  it('a poll after an outage longer than it can cover reloads instead of appending over a hole', async () => {
    const s = await outage(6_300_000);
    expect(contiguous(s.cols.time)).toBe(true);
    expect(s.cols.time[s.cols.time.length - 1]).toBe(BAR_T + 6300);
  }, 30_000);

  it('a poll that overlaps the series (market closed, nothing new) never reloads', async () => {
    await setup([makeAlert()], [98, 99, 99], { ALERTS_POLL_MS: '5000' });
    h!.feed.setLive('reconnecting');
    h!.feed.getBarsCalls.length = 0;
    // Hours pass with no new bars (weekend): polls keep succeeding, none needs a reload.
    for (let k = 0; k < 20; k++) await h!.clock.advance(30_000);
    await h!.service.whenIdle();
    expect(h!.feed.getBarsCalls.length).toBeGreaterThan(0);
    expect(h!.feed.getBarsCalls.every((c) => c.limit <= 100)).toBe(true);
  });
  // ---- gaps visible only in the bar times, and the live reconnect backfill

  type GapSeries = SeriesPrivate & {
    cols: { time: Float64Array };
    lastDataAt: number;
    gen: number;
    resyncAt: number | null;
    missingSpanOpen(lastT: number, firstT: number): boolean;
  };
  const colTimes = (s: GapSeries) => [...s.cols.time];

  it('a short poll fetch that starts after the stored bars (not a closed market) reloads', async () => {
    await setup([makeAlert()], [98, 99, 99], { ALERTS_POLL_MS: '5000' });
    h!.feed.setLive('reconnecting');
    h!.feed.failBars = new FeedError('bad gateway', 502);
    await h!.clock.advance(30_000);
    // The provider kept only two recent bars: fewer than the poll asked for, none overlapping.
    h!.feed.setBars('TEST', '1m', [bar(BAR_T + 600, 100), bar(BAR_T + 660, 101)]);
    h!.feed.failBars = null;
    await h!.clock.advance(10_000);
    await h!.service.whenIdle();
    const s = h!.service.series()[0]! as unknown as GapSeries;
    expect(colTimes(s)).toEqual([BAR_T + 600, BAR_T + 660]); // reloaded, not appended over a hole
  });

  it('missingSpanOpen: a closed market is no gap, an open session is', async () => {
    h = await harness();
    h.feed.infos.set('TEST', { ...INFO, session: '1430-2100' }); // UTC, Mon-Fri
    h.api.alerts = [makeAlert()];
    h.feed.setBars('TEST', '1m', minuteBars(BAR_T, [98, 99, 99]));
    await h.start();
    const s = h.service.series()[0]! as unknown as GapSeries;
    const fri2059 = 1_792_074_600 + 86_400 + (20 * 3600 + 59 * 60 - (14 * 3600 + 30 * 60));
    const mon1430 = fri2059 + 3 * 86_400 - (20 * 3600 + 59 * 60) + 14 * 3600 + 30 * 60;
    s.lastDataAt = fri2059 * 1000 + 30_000; // last data right after Friday's last bar
    expect(s.missingSpanOpen(fri2059, mon1430)).toBe(false); // weekend + overnight
    expect(s.missingSpanOpen(fri2059, mon1430 + 600)).toBe(true); // Monday's first 10 min missing
    s.lastDataAt = (BAR_T + 30) * 1000;
    expect(s.missingSpanOpen(BAR_T, BAR_T + 600)).toBe(true); // same session
    s.lastDataAt = (BAR_T + 600) * 1000; // data kept coming until the first fetched bar
    expect(s.missingSpanOpen(BAR_T, BAR_T + 600)).toBe(false);
  });

  it('missingSpanOpen without session info: only when data stopped before the first bar', async () => {
    await setup();
    const s = h!.service.series()[0]! as unknown as GapSeries;
    s.lastDataAt = (BAR_T + 30) * 1000;
    expect(s.missingSpanOpen(BAR_T, BAR_T + 60)).toBe(false); // the very next bar
    expect(s.missingSpanOpen(BAR_T, BAR_T + 300)).toBe(true);
    s.lastDataAt = (BAR_T + 300) * 1000; // we were polling right up to it
    expect(s.missingSpanOpen(BAR_T, BAR_T + 300)).toBe(false);
  });

  it('a live reconnect backfills the bars closed during the outage (once, spread)', async () => {
    await setup([makeAlert()], [98, 99, 99], { ALERTS_POLL_MS: '5000' });
    await h!.clock.advance(300_000); // live stays "open" but delivers nothing
    const all: number[] = [];
    for (let t = BAR_T - 120; t <= BAR_T + 300; t += 60) all.push(100 + (t % 7));
    h!.feed.setBars('TEST', '1m', minuteBars(BAR_T + 300, all));
    const s = h!.service.series()[0]! as unknown as GapSeries;
    expect(s.cols.time[s.cols.time.length - 1]).toBe(BAR_T);
    h!.feed.getBarsCalls.length = 0;
    h!.feed.resync();
    h!.feed.resync(); // coalesced
    await h!.clock.advance(6_000);
    await h!.service.whenIdle();
    expect(s.cols.time[s.cols.time.length - 1]).toBe(BAR_T + 300);
    expect(contiguous(s.cols.time)).toBe(true);
    expect(h!.feed.getBarsCalls.filter((c) => c.limit >= 7).length).toBe(1);
    expect(s.polling).toBe(false);
  });

  it('a resync request of a superseded subscription is ignored', async () => {
    await setup();
    const s = h!.service.series()[0]! as unknown as GapSeries & {
      requestResync(gen: number): void;
    };
    s.requestResync(s.gen - 1);
    expect(s.resyncAt).toBeNull();
    s.requestResync(s.gen);
    expect(s.resyncAt).not.toBeNull();
  });
});

describe('higher timeframe loading', () => {
  const HOUR = BAR_T - (BAR_T % 3600);
  const pivotAbove: AlertSpec = {
    schemaVersion: 1,
    left: { kind: 'price', field: 'close' },
    condition: {
      op: 'greater',
      right: {
        kind: 'indicator',
        ref: {
          instances: [{ id: 'p', type: 'pivot-points', inputs: { timeframe: '1h' } }],
          instanceId: 'p',
          outputId: 'p',
          title: 'Pivots',
        },
      },
    },
    trigger: 'everyTime',
  };
  const hourly = (level: number) => [-7200, -3600, 0].map((d) => bar(HOUR + d, level));
  const hourCalls = () => h!.feed.getBarsCalls.filter((c) => c.interval.unit === 'hour').length;

  it('retries a failed or empty load with backoff, without firing by itself', async () => {
    h = await harness();
    h.api.alerts = [makeAlert({ spec: pivotAbove })];
    h.feed.setBars('TEST', '1m', minuteBars(BAR_T, [98, 99, 99]));
    const getBars = h.feed.getBars.bind(h.feed);
    let failing = true;
    h.feed.getBars = async (req) => {
      const res = await getBars(req);
      if (failing && req.interval.unit === 'hour') throw new FeedError('down', 502);
      return res;
    };
    await h.start();
    expect(hourCalls()).toBe(1);
    await h.clock.advance(6_000);
    expect(hourCalls()).toBe(2); // 5 s
    await h.clock.advance(6_000);
    expect(hourCalls()).toBe(2); // then 10 s
    failing = false; // answers, but with no bars yet
    await h.clock.advance(6_000);
    expect(hourCalls()).toBe(3);
    h.feed.setBars('TEST', '1h', hourly(50));
    await h.clock.advance(25_000);
    await h.service.whenIdle();
    expect(hourCalls()).toBe(4);
    expect(h.feed.subscriptions).toBe(2);
    expect(h.api.fires).toHaveLength(0);
    await h.clock.advance(600_000);
    expect(hourCalls()).toBe(4);
    await tick(101);
    await until(() => h!.api.fires.length === 1, 'fire on the next sample');
  });

  it('refetches its bars after a live reconnect, keeping one subscription', async () => {
    h = await harness();
    h.api.alerts = [makeAlert({ spec: pivotAbove })];
    h.feed.setBars('TEST', '1m', minuteBars(BAR_T, [98, 99, 99]));
    h.feed.setBars('TEST', '1h', hourly(200));
    await h.start();
    await tick(101);
    expect(h.api.fires).toHaveLength(0);
    h.feed.setBars('TEST', '1h', hourly(50)); // what the outage hid
    h.feed.resync();
    await h.clock.advance(6_000);
    await h.service.whenIdle();
    expect(hourCalls()).toBe(2);
    expect(h.feed.subscriptions).toBe(2);
    await tick(101);
    await until(() => h!.api.fires.length === 1, 'fire against the fresh bars');
  });
});

describe('expiry with unsent fires', () => {
  const expiring = () => makeAlert({ expiresAt: new Date((BAR_T + 40) * 1000).toISOString() });
  const outage = () => Array.from({ length: 100 }, () => ({ status: 0, drop: true }));
  const advanceUntil = async (cond: () => boolean) => {
    for (let i = 0; i < 100 && !cond(); i++) {
      await h!.clock.advance(5_000);
      await settle();
    }
    await until(cond);
  };

  it('delivers them before posting `expired`', async () => {
    await setup([expiring()]);
    h!.api.fireScript = outage();
    await tick(101);
    await h!.clock.advance(20_000);
    await h!.service.whenIdle();
    expect(h!.service.series()).toHaveLength(0); // no longer evaluated
    expect(h!.service.fires.pending).toBe(1);
    expect(h!.api.statuses).toHaveLength(0);
    await h!.service.sync(); // still `active` in the API: keeps them
    await h!.service.sync(['a1']);
    expect(h!.service.fires.pending).toBe(1);
    h!.api.fireScript = [];
    await advanceUntil(() => h!.api.statuses.length === 1);
    expect(h!.api.fires).toHaveLength(1);
    expect(h!.api.statuses[0]!.body.status).toBe('expired');
  });

  it('delivers them after a restart too', async () => {
    await setup([expiring()]);
    h!.api.fireScript = outage();
    await tick(101);
    await h!.clock.advance(20_000);
    const stopping = h!.service.stop();
    await h!.clock.advance(5_000);
    await stopping;
    expect(h!.api.statuses).toHaveLength(0);
    h!.api.fireScript = [];
    await h!.restart();
    await advanceUntil(() => h!.api.statuses.length === 1);
    expect(h!.api.fires).toHaveLength(1);
  });

  it('still drops them when the alert is deleted meanwhile', async () => {
    await setup([expiring()]);
    h!.api.fireScript = outage();
    await tick(101);
    await h!.clock.advance(20_000);
    h!.api.alerts = [];
    h!.control.alertsChanged([], ['a1']);
    await h!.service.whenIdle();
    expect(h!.service.fires.pending).toBe(0);
    h!.api.fireScript = [];
    await h!.clock.advance(70_000); // let the send in flight finish
    expect(h!.api.statuses).toHaveLength(0);
  });
});
