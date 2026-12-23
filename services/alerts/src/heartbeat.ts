/** `POST /alerts/service/heartbeat` every 30 s (docs/alerts.md §3.1). */
import type { ServiceHeartbeat } from '@tickerglass/alerts';
import { ApiError, type ApiClient } from './api';
import type { Clock } from './clock';
import { errText, type Logger } from './log';
import type { MetricsSnapshot } from './metrics';

export const HEARTBEAT_MS = 30_000;

export interface HeartbeatStats {
  series: number;
  liveSymbols: number;
  polledSeries: number;
  lastError: string | null;
  waiting: { alertId: string; reason: string; resumeAt: number }[];
  metrics: MetricsSnapshot;
  /** The screener's script columns are on. */
  screener?: boolean;
}

/** The most waiting alerts one heartbeat carries (the API accepts 500). */
const MAX_WAITING = 200;

export class Heartbeat {
  private cancel: (() => void) | null = null;
  /** The API rejected a heartbeat with `metrics` (422): an older API, so stop sending them. */
  private metricsRejected = false;
  /** The same for `screener`. */
  private screenerRejected = false;

  constructor(
    private readonly api: Pick<ApiClient, 'heartbeat'>,
    private readonly clock: Clock,
    private readonly log: Logger,
    private readonly stats: () => HeartbeatStats,
    private readonly version: string,
    private readonly startedAt: number,
  ) {}

  start(): void {
    void this.beat();
    this.cancel = this.clock.setInterval(() => void this.beat(), HEARTBEAT_MS);
  }

  stop(): void {
    this.cancel?.();
    this.cancel = null;
  }

  async beat(): Promise<void> {
    const s = this.stats();
    const hb: ServiceHeartbeat = {
      version: this.version,
      startedAt: new Date(this.startedAt).toISOString(),
      series: s.series,
      liveSymbols: s.liveSymbols,
      polledSeries: s.polledSeries,
      lastError: s.lastError ? s.lastError.slice(0, 1000) : null,
      waiting: s.waiting.slice(0, MAX_WAITING).map((w) => ({
        alertId: w.alertId,
        reason: w.reason.slice(0, 500),
        resumeAt: new Date(w.resumeAt).toISOString(),
      })),
      ...(this.metricsRejected ? {} : { metrics: s.metrics }),
      ...(s.screener === undefined || this.screenerRejected ? {} : { screener: s.screener }),
    };
    try {
      await this.send(hb);
    } catch (err) {
      this.log.debug('heartbeat failed', { error: errText(err) });
    }
  }

  /**
   * POST; a 422 is retried without the fields an older API does not know: first without
   * `screener`, then without `metrics` as well.
   */
  private async send(hb: ServiceHeartbeat): Promise<void> {
    const unknownField = (err: unknown) => err instanceof ApiError && err.status === 422;
    const { screener, ...older } = hb;
    try {
      await this.api.heartbeat(hb);
      return;
    } catch (err) {
      if (!unknownField(err) || (screener === undefined && hb.metrics === undefined)) throw err;
      if (screener !== undefined) {
        try {
          await this.api.heartbeat(older);
          this.screenerRejected = true;
          this.log.info('API does not accept the screener flag; upgrade the API');
          return;
        } catch (again) {
          if (!unknownField(again) || older.metrics === undefined) throw again;
        }
      }
    }
    const { metrics: _dropped, ...oldest } = older;
    await this.api.heartbeat(oldest);
    // Accepted without them: the metrics were the problem (an API that predates them).
    this.metricsRejected = true;
    this.screenerRejected ||= screener !== undefined;
    this.log.info('API does not accept heartbeat metrics; upgrade the API');
  }
}
