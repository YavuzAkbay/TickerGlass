/**
 * Script columns of the screener (docs/alerts.md §2.9): pulls a due column from the API,
 * evaluates one plot output of the script on the daily bars of every symbol and posts the last
 * two values back.
 *
 * The scripts run in a `ScriptHost` of this worker alone (its own child process, started for a
 * run and disposed when nothing is due), so a fault, a hold or a crash here never reaches the
 * alerts' scripts. All script work is asynchronous IPC: the service's event loop is not blocked.
 */
import {
  resolveInputs,
  sameValue,
  USER_SCRIPT_API_VERSION,
  USER_SCRIPT_PREFIX,
} from '@tickerglass/indicators';
import { ApiError, type ApiClient } from '../api';
import type { Clock } from '../clock';
import type { Config } from '../config';
import { errText, type Logger } from '../log';
import { ScriptCatalog } from '../scripts/catalog';
import { childEntry } from '../scripts/childBundle';
import { ScriptCallError, ScriptFault, ScriptHost, ScriptUnavailable } from '../scripts/host';
import type { CheckResult, Columns, SeriesContext, SeriesResult } from '../scripts/protocol';
import { CHECK_LIVE_BARS, mismatchText } from '../scripts/userSeries';
import type { ScreenerSeries, ScreenerValue, ScreenerWork } from './protocol';

export const POLL_MS = 30_000;
/** The API has no screener script routes (an older one): ask again this much later. */
export const MISSING_ROUTE_MS = 30 * 60_000;
export const SYMBOL_MS = 2000;
export const COLUMN_MS = 120_000;
/** Symbols over their time limit that end a column's run. */
export const MAX_TIMEOUTS = 5;
const BARS_BATCH = 25;
const RESULTS_BATCH = 200;
const MAX_ERROR = 500;
/** Zone of a series that names none, or one this runtime does not know. */
const DEFAULT_TIMEZONE = 'America/New_York';
/** How long `stop` waits for the run to notice (it may sit in a slow API request). */
const STOP_WAIT_MS = 1000;
/** Series key and instance hash in the isolate: one symbol is open at a time. */
const KEY = 'screener';
const HASH = 'column';
const ORDER_DEPENDENT =
  'script values depend on which symbols ran before: keep state in ta, see Check';

export interface ScreenerWorkerDeps {
  api: ApiClient;
  clock: Clock;
  config: Config;
  log: Logger;
  /** The host of one run (tests). Default: isolates in a child process of the worker's own. */
  createHost?: (() => Promise<ScriptHost>) | undefined;
  /** Time limit of one column, wall clock (tests). */
  columnMs?: number;
}

export interface ScreenerWorker {
  /** Begin polling. A no-op after `stop`. */
  start(): void;
  /** Stop polling, kill the script process and wait (briefly) for the run to end. */
  stop(): Promise<void>;
  /** Run every due column now; resolves when the queue is empty (tests). */
  runQueue(): Promise<void>;
}

/**
 * Why the run cannot go on. `error` null = leave the column without a word (stopping, stale key,
 * API down); `next` = the queue can be asked again at once.
 */
class RunEnd {
  constructor(
    readonly error: string | null,
    readonly next = false,
  ) {}
}

/** The last two values of the output on one symbol's bars. */
interface Pair {
  value: number;
  prev: number;
}

/** A computed symbol, kept to compute it again at the end of the run. */
interface Sample {
  cols: Columns;
  context: SeriesContext;
  result: Pair;
}

interface Run {
  work: ScreenerWork;
  checked: boolean;
  /** A symbol of the work item had bars (also malformed ones). */
  hadBars: boolean;
  first: Sample | null;
  last: Sample | null;
  values: ScreenerValue[];
  failed: number;
  timeouts: number;
}

/** Host of the screener: like the alerts', with a time limit per symbol below the load limit. */
export function screenerHostOptions(config: Config, clock: Clock, log: Logger) {
  return {
    memoryMb: config.scriptMemoryMb,
    loadMs: config.scriptLoadMs,
    tickMs: config.scriptTickMs,
    computeMs: SYMBOL_MS,
    clock,
    log,
  };
}

function isWork(w: unknown): w is ScreenerWork {
  if (typeof w !== 'object' || w === null) return false;
  const o = w as Record<string, unknown>;
  return (
    ['columnId', 'ownerId', 'key', 'scriptId', 'source', 'output', 'asOf'].every(
      (k) => typeof o[k] === 'string',
    ) &&
    typeof o['revision'] === 'number' &&
    typeof o['inputs'] === 'object' &&
    o['inputs'] !== null &&
    Array.isArray(o['symbols']) &&
    o['symbols'].every((s) => typeof s === 'string')
  );
}

function timezoneOf(v: unknown): string {
  if (typeof v !== 'string' || v === '') return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v });
    return v;
  } catch {
    return DEFAULT_TIMEZONE; // not a zone name
  }
}

function sessionOf(v: unknown): string | null {
  return typeof v === 'string' && /^\d{4}-\d{4}$/.test(v) ? v : null;
}

/** Script errors are untrusted text: no control characters or lone surrogates, bounded length. */
function cleanError(text: string): string {
  return Array.from(text.replace(/[\p{Cc}\p{Cs}]+/gu, ' '))
    .slice(0, MAX_ERROR)
    .join('');
}

/** The series as isolate columns; null when it has no bars, throws when it is malformed. */
function columns(s: ScreenerSeries | undefined): Columns | null {
  if (s === undefined || s === null) return null;
  const col = (v: unknown): Float64Array => {
    if (!Array.isArray(v) || v.length !== s.time.length) throw new Error('malformed bars');
    return Float64Array.from(v as number[]);
  };
  if (!Array.isArray(s.time)) throw new Error('malformed bars');
  if (s.time.length === 0) return null;
  return {
    time: col(s.time),
    open: col(s.open),
    high: col(s.high),
    low: col(s.low),
    close: col(s.close),
    volume: col(s.volume),
  };
}

export function createScreenerWorker(deps: ScreenerWorkerDeps): ScreenerWorker {
  const { api, clock, config, log } = deps;
  const columnMs = deps.columnMs ?? COLUMN_MS;
  const createHost =
    deps.createHost ??
    (() =>
      ScriptHost.createIsolated({
        ...screenerHostOptions(config, clock, log),
        process: { entry: childEntry, processMb: config.screenerProcessMb },
      }));
  let host: ScriptHost | null = null;
  let stopped = false;
  let running: Promise<void> | null = null;
  let cancelTimer: (() => void) | null = null;
  let nextMs = POLL_MS;
  let missingRoute = false;
  let lastPollError: string | null = null;

  function disposeHost(): void {
    host?.dispose();
    host = null;
  }

  async function fetchWork(): Promise<ScreenerWork | null> {
    let work: unknown;
    try {
      work = await api.screenerWork();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        nextMs = MISSING_ROUTE_MS;
        if (!missingRoute) log.info('the API has no screener script columns, asking again later');
        missingRoute = true;
        return null;
      }
      const text = errText(err);
      if (text !== lastPollError) log.warn('could not ask for screener work', { error: text });
      lastPollError = text;
      return null;
    }
    missingRoute = false;
    lastPollError = null;
    if (work === null) return null;
    if (isWork(work)) return work;
    log.warn('screener work is malformed, ignored');
    return null;
  }

  /** Send the collected values; throws `RunEnd` when the column must be dropped. */
  async function post(run: Run, done: boolean, error: string | null): Promise<void> {
    if (stopped) throw new RunEnd(null);
    const { columnId, ownerId, key } = run.work;
    const values = run.values.splice(0, RESULTS_BATCH);
    try {
      await api.screenerResults({
        columnId,
        ownerId,
        key,
        values,
        failed: run.failed,
        done,
        error: error === null ? null : cleanError(error),
      });
    } catch (err) {
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        log.info('screener column dropped, it is no longer current', { columnId });
        throw new RunEnd(null, true);
      }
      log.warn('could not post screener results', { columnId, error: errText(err) });
      // Refused or failing on the API's side: say so once. Unreachable: the column stays due.
      if (err instanceof ApiError && err.status !== 0) await reportFailure(run, err);
      throw new RunEnd(null);
    }
  }

  /** One attempt to end the column with an error and no values, after its results were not taken. */
  async function reportFailure(run: Run, cause: ApiError): Promise<void> {
    if (stopped) return;
    const { columnId, ownerId, key } = run.work;
    try {
      await api.screenerResults({
        columnId,
        ownerId,
        key,
        values: [],
        failed: run.failed,
        done: true,
        error: cleanError(`the results could not be stored: ${cause.message}`),
      });
    } catch (err) {
      log.warn('could not report a screener column as failed', { columnId, error: errText(err) });
    }
  }

  /** The work item's script, read the way the alerts read the stored ones (owner + id). */
  function catalogOf(work: ScreenerWork): ScriptCatalog {
    const catalog = new ScriptCatalog();
    catalog.apply([
      {
        id: work.scriptId,
        ownerId: work.ownerId,
        name: '',
        source: work.source,
        manifest: work.manifest,
        apiVersion: USER_SCRIPT_API_VERSION,
        revision: work.revision,
      },
    ]);
    return catalog;
  }

  /** Why the column cannot run at all, found without running code. */
  function refusal(work: ScreenerWork): string | null {
    const catalog = catalogOf(work);
    const manifest = catalog.get(work.scriptId, work.ownerId)?.manifest;
    const def = catalog.registry().get(USER_SCRIPT_PREFIX + work.scriptId);
    if (!manifest || !def) return 'the script has no saved manifest: open it and save it again';
    if (manifest.repaints === true) return 'repainting scripts cannot be used in the screener';
    if (!def.outputs.some((o) => o.id === work.output && o.type === 'plot'))
      return `script output '${work.output}' is not a plot — edit the column`;
    let inputsOk = Object.keys(work.inputs).every((k) => k in def.inputs);
    if (inputsOk) {
      try {
        resolveInputs(def, work.inputs as never);
      } catch {
        inputsOk = false;
      }
    }
    return inputsOk ? null : 'script inputs changed — edit the column';
  }

  /** Put the script into the host as a new entry (no isolate, hold or fault count) and compile it. */
  async function load(h: ScriptHost, work: ScreenerWork): Promise<void> {
    h.setScripts([]);
    h.setScripts(catalogOf(work).list());
    const r = await h.ensure(work.scriptId);
    if (!r.ok) throw new RunEnd(r.reason);
  }

  /**
   * The editor's Check on the open series, as alerts run it (within the load limit): a script
   * that keeps state outside `ta` ends the column.
   */
  async function check(h: ScriptHost, work: ScreenerWork, cols: Columns): Promise<void> {
    let res: CheckResult;
    try {
      res = (await h.callAsync<CheckResult>(work.scriptId, 'check', [KEY, HASH, CHECK_LIVE_BARS]))
        .value;
    } catch (err) {
      if (err instanceof ScriptCallError) throw new RunEnd(`script failed: ${err.message}`);
      // A fault here is not one symbol running out of its 2 s.
      if (err instanceof ScriptUnavailable) throw new RunEnd(err.reason);
      throw err;
    }
    if (res.ok) return;
    throw new RunEnd(
      'error' in res ? res.error : mismatchText(res.mismatch, cols.time[res.mismatch.index] ?? NaN),
    );
  }

  /** Last and previous value of the output on `cols`; null when the script failed on them. */
  async function evaluate(
    h: ScriptHost,
    work: ScreenerWork,
    context: SeriesContext,
    cols: Columns,
    run: Run | null,
  ): Promise<Pair | null> {
    const hashes = new Set([HASH]);
    const n = cols.time.length;
    const res = (
      await h.callAsync<SeriesResult>(
        work.scriptId,
        'open',
        [KEY, context, cols, [{ hash: HASH, inputs: work.inputs }]],
        { hashes, barCount: n },
      )
    ).value;
    // Once per column, on the first symbol with bars to compute before the live ones.
    if (run && !run.checked && n > CHECK_LIVE_BARS && res.errors[HASH] === undefined) {
      await check(h, work, cols);
      run.checked = true;
    }
    // Frees the isolate's copy of the bars before the next symbol.
    await h.callAsync(work.scriptId, 'close', [KEY]);
    const update = res.updates[0];
    const out = update?.values[work.output];
    if (res.errors[HASH] !== undefined || !update || !out) return null;
    const at = (i: number) => out[i - update.from] ?? NaN;
    return { value: at(n - 1), prev: at(n - 2) };
  }

  async function runSymbols(run: Run, deadline: number): Promise<void> {
    const { work } = run;
    const checkTime = () => {
      if (stopped) throw new RunEnd(null);
      if (clock.now() >= deadline)
        throw new RunEnd(`the run took longer than ${Math.round(columnMs / 1000)} s`);
    };
    if (!host) {
      let created: ScriptHost;
      try {
        created = await createHost();
      } catch (err) {
        log.error('screener script runtime could not be loaded', { error: errText(err) });
        throw new RunEnd('user scripts are unavailable: the script runtime could not be loaded');
      }
      if (stopped) {
        created.dispose();
        throw new RunEnd(null);
      }
      host = created;
    }
    const h = host;
    await load(h, work);
    for (let from = 0; from < work.symbols.length; from += BARS_BATCH) {
      checkTime();
      const symbols = work.symbols.slice(from, from + BARS_BATCH);
      let bars;
      try {
        bars = await api.screenerBars(symbols, work.asOf);
      } catch (err) {
        log.warn('could not read screener bars', { columnId: work.columnId, error: errText(err) });
        // The API will hand the column out again: only a request it refuses ends the run.
        if (err instanceof ApiError && !err.transient)
          throw new RunEnd(`could not read the bars: ${err.message}`);
        throw new RunEnd(null);
      }
      if (typeof bars?.series !== 'object' || !bars.series)
        throw new RunEnd('the API sent malformed bars');
      for (const symbol of symbols) {
        checkTime();
        let value: number | null = null;
        let prev: number | null = null;
        try {
          const series = Object.hasOwn(bars.series, symbol) ? bars.series[symbol] : undefined;
          const cols = columns(series);
          if (cols) {
            run.hadBars = true;
            // The facts a daily alert on this symbol gets.
            const context: SeriesContext = {
              timezone: timezoneOf(series?.timezone),
              session: sessionOf(series?.session),
              intervalSeconds: 86_400,
            };
            const r = await evaluate(h, work, context, cols, run);
            if (r) {
              run.last = { cols, context, result: r };
              run.first ??= run.last;
            }
            if (r && Number.isFinite(r.value)) value = r.value;
            else run.failed++;
            if (r && Number.isFinite(r.prev)) prev = r.prev;
          }
        } catch (err) {
          if (stopped) throw new RunEnd(null);
          if (err instanceof RunEnd) throw err;
          if (err instanceof ScriptFault && err.kind === 'timeout') {
            run.failed++;
            if (++run.timeouts >= MAX_TIMEOUTS)
              throw new RunEnd(
                `stopped after ${MAX_TIMEOUTS} symbols ran out of time (${SYMBOL_MS / 1000} s each)`,
              );
            await load(h, work); // the isolate is gone with the timeout
          } else if (err instanceof ScriptUnavailable) {
            throw new RunEnd(err.reason);
          } else {
            run.hadBars = true; // malformed bars are bars, and a failure
            run.failed++;
            log.debug('screener symbol failed', {
              columnId: work.columnId,
              symbol,
              error: errText(err),
            });
          }
        }
        run.values.push({ symbol, value, prev });
        if (run.values.length >= RESULTS_BATCH) await post(run, false, null);
      }
    }
    // Nothing to compute on is not a column of empty values.
    if (!run.hadBars) throw new RunEnd('no daily prices are stored yet');
    checkTime();
    await checkOrder(h, run);
  }

  /**
   * State carried between symbols that Check cannot see (a value cached from the first symbol):
   * the first symbol is computed again after all the others, then the last one in a fresh
   * isolate. Either differing ends the column; its values are not swapped in.
   */
  async function checkOrder(h: ScriptHost, run: Run): Promise<void> {
    const { work, first, last } = run;
    const again = async (s: Sample) => {
      try {
        const r = await evaluate(h, work, s.context, s.cols, null);
        if (!r || !sameValue(r.value, s.result.value) || !sameValue(r.prev, s.result.prev))
          throw new RunEnd(ORDER_DEPENDENT);
      } catch (err) {
        if (err instanceof ScriptUnavailable) throw new RunEnd(err.reason);
        throw err;
      }
    };
    if (!first || !last) return;
    await again(first);
    await load(h, work);
    await again(last);
  }

  /** One column from refusal to the final post. False = leave the queue until the next poll. */
  async function runColumn(work: ScreenerWork): Promise<boolean> {
    const { columnId, scriptId } = work;
    const run: Run = {
      work,
      checked: false,
      hadBars: false,
      first: null,
      last: null,
      values: [],
      failed: 0,
      timeouts: 0,
    };
    const started = clock.now();
    log.info('screener column started', { columnId, scriptId, symbols: work.symbols.length });
    let error: string | null;
    try {
      error = refusal(work);
      if (error === null) await runSymbols(run, started + columnMs);
    } catch (err) {
      if (stopped) return false;
      if (err instanceof RunEnd) {
        if (err.error === null) return err.next;
        error = err.error;
      } else {
        error = `the run failed: ${errText(err)}`;
      }
      // Whatever ended the run may have left the isolate or its process unusable; its values
      // are not wanted any more.
      run.values = [];
      disposeHost();
    }
    try {
      await post(run, true, error);
    } catch (err) {
      if (err instanceof RunEnd) return err.next;
      log.warn('could not finish a screener column', { columnId, error: errText(err) });
      return false;
    }
    const fields = { columnId, scriptId, failed: run.failed, ms: clock.now() - started };
    if (error === null) log.info('screener column done', fields);
    else log.warn('screener column failed', { ...fields, error });
    return true;
  }

  async function drain(): Promise<void> {
    // A column the API hands out again at once (results not taken) waits for the next poll.
    const seen = new Set<string>();
    try {
      while (!stopped) {
        const work = await fetchWork();
        if (!work || stopped) break;
        const id = `${work.ownerId}\0${work.columnId}\0${work.key}`;
        if (seen.has(id)) break;
        seen.add(id);
        if (!(await runColumn(work))) break;
      }
    } catch (err) {
      log.error('screener run failed', { error: errText(err) });
    } finally {
      disposeHost();
    }
  }

  function runQueue(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (!running) {
      nextMs = POLL_MS;
      running = drain().finally(() => {
        running = null;
      });
    }
    return running;
  }

  function schedule(ms: number): void {
    if (stopped) return;
    cancelTimer = clock.setTimeout(() => void runQueue().then(() => schedule(nextMs)), ms);
  }

  return {
    start() {
      if (stopped || cancelTimer) return;
      schedule(0);
    },
    runQueue,
    async stop() {
      stopped = true;
      cancelTimer?.();
      cancelTimer = null;
      disposeHost();
      if (!running) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, STOP_WAIT_MS);
      });
      await Promise.race([running, limit]);
      clearTimeout(timer);
    },
  };
}
