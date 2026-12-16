/** Dividend, split and earnings markers on the chart (group `events`, in a strip along the pane bottom). */
import { isExpressionSymbol, PALETTE, type ChartMarker } from '@tickerglass/engine';
import { useReplayStore } from '../replay/store';
import type { ChartSession } from '../chart/session';
import type { InsiderTrade, InsidersResponse } from '../api/insiders';
import { fmtCompact } from '../sidebar/format';
import { insidersCache, onInsidersInvalidated, symbolKey } from '../symbolInfo/api';
import { isOpenMarket, tradeValue } from '../symbolInfo/insidersModel';
import { fetchEvents, type EventsResponse } from './api';
import { useEventPrefs, type EventPrefs } from './prefs';

export const EVENT_GROUP = 'events';
export const INSIDER_GROUP = 'insiders';

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Compact number: up to 4 decimals, no trailing zeros. */
const fmt = (v: number): string => String(Number(v.toFixed(4)));

/** "4:1" for a ratio of 4, "1:2" for 0.5 (new shares : old shares). */
export function splitLabel(ratio: number): string {
  if (ratio >= 1) return `${fmt(ratio)}:1`;
  return `1:${fmt(1 / ratio)}`;
}

/**
 * Markers of `data` for the enabled kinds. With `before` (replay clock), events
 * at or after it are left out: they have not happened yet. An earnings date
 * after `now` (unix seconds) reads as upcoming and is drawn past the last bar.
 */
export function buildEventMarkers(
  data: EventsResponse | null | undefined,
  prefs: EventPrefs,
  before: number = Infinity,
  now: number = Date.now() / 1000,
): ChartMarker[] {
  const out: ChartMarker[] = [];
  if (!data) return out;
  if (prefs.dividends)
    for (const d of data.dividends ?? []) {
      if (!num(d.t) || d.t >= before) continue;
      out.push({
        id: `div-${d.t}`,
        time: d.t,
        position: 'paneBottom',
        color: PALETTE.cyan,
        shape: 'letter',
        text: 'D',
        tooltip: num(d.amount) ? `Dividend ${fmt(d.amount)}` : 'Dividend',
      });
    }
  if (prefs.splits)
    for (const s of data.splits ?? []) {
      if (!num(s.t) || s.t >= before || !num(s.ratio) || s.ratio <= 0) continue;
      out.push({
        id: `split-${s.t}`,
        time: s.t,
        position: 'paneBottom',
        color: PALETTE.violet,
        shape: 'letter',
        text: 'S',
        tooltip: `Split ${splitLabel(s.ratio)}`,
      });
    }
  if (prefs.earnings)
    for (const e of data.earnings ?? []) {
      if (!num(e.t) || e.t >= before) continue;
      const parts = [e.t > now ? 'Earnings (upcoming)' : 'Earnings'];
      if (num(e.epsEstimate)) parts.push(`estimate ${fmt(e.epsEstimate)}`);
      if (num(e.epsActual)) parts.push(`actual ${fmt(e.epsActual)}`);
      if (num(e.surprisePercent))
        parts.push(`surprise ${e.surprisePercent > 0 ? '+' : ''}${fmt(e.surprisePercent)}%`);
      out.push({
        id: `earn-${e.t}`,
        time: e.t,
        position: 'paneBottom',
        color: PALETTE.primary,
        shape: 'letter',
        text: 'E',
        tooltip: parts.join(' · '),
      });
    }
  return out;
}

/**
 * One marker per trade day for the open-market purchases and sales in `trades`: a green `B`
 * below the bar when the day's net is buying, a red `S` above it when selling (days that net
 * to zero are skipped). Trades at or after `before` (replay clock) or after `now` (unix
 * seconds) are left out.
 */
export function buildInsiderMarkers(
  trades: readonly InsiderTrade[] | null | undefined,
  before: number = Infinity,
  now: number = Date.now() / 1000,
): ChartMarker[] {
  const days = new Map<number, { count: number; net: number; shares: number }>();
  for (const tr of trades ?? []) {
    if (!isOpenMarket(tr) || !num(tr.t) || tr.t > now) continue;
    // Public once filed: on a replay chart the filing date gates it (the marker stays on the trade day).
    const filed = Date.parse(`${tr.filed}T00:00:00Z`) / 1000;
    if ((Number.isFinite(filed) ? Math.max(filed, tr.t) : tr.t) >= before) continue;
    const sign = tr.code === 'P' ? 1 : -1;
    const value = tradeValue(tr);
    const d = days.get(tr.t) ?? { count: 0, net: 0, shares: 0 };
    d.count++;
    d.shares += sign * (num(tr.shares) ? tr.shares : 0);
    if (value !== null) d.net += sign * value;
    days.set(tr.t, d);
  }
  const out: ChartMarker[] = [];
  for (const [t, d] of [...days].sort((a, b) => a[0] - b[0])) {
    const dir = d.net !== 0 ? Math.sign(d.net) : Math.sign(d.shares);
    if (dir === 0) continue;
    const buy = dir > 0;
    const worth = d.net !== 0 ? ` · $${fmtCompact(Math.abs(d.net))}` : '';
    out.push({
      id: `insider-${t}`,
      time: t,
      position: buy ? 'belowBar' : 'aboveBar',
      color: buy ? PALETTE.up : PALETTE.down,
      shape: 'letter',
      text: buy ? 'B' : 'S',
      tooltip: `Insider ${buy ? 'buying' : 'selling'} · ${d.count} trade${d.count === 1 ? '' : 's'}${worth}`,
    });
  }
  return out;
}

/**
 * Keep `chart`'s insider markers (group `insiders`) in sync with the symbol, the pref and the
 * replay clock. Nothing is fetched while the pref is off; a non-US symbol (status not ok)
 * simply has none.
 */
function attachInsiders(session: Pick<ChartSession, 'id' | 'chart' | 'view'>): () => void {
  const { chart } = session;
  let data: InsidersResponse | null = null;
  let token = 0;
  let disposed = false;

  const apply = () => {
    if (disposed) return;
    const on = useEventPrefs.getState().insiders;
    const replay = useReplayStore.getState();
    const replaying =
      replay.status !== 'off' && Number.isFinite(replay.next) && replay.chartId === session.id;
    const markers =
      on && data?.status === 'ok'
        ? buildInsiderMarkers(data.trades, replaying ? replay.next : Infinity)
        : [];
    chart.setMarkers(INSIDER_GROUP, markers);
  };

  const load = () => {
    const symbol = session.view.getState().symbol;
    const mine = ++token;
    data = null;
    apply();
    if (!useEventPrefs.getState().insiders || isExpressionSymbol(symbol)) return;
    insidersCache.get(symbolKey(symbol)).then(
      (res) => {
        if (mine !== token) return;
        data = res;
        apply();
      },
      () => {
        // SEC data unavailable (not an error for the chart): no insider markers.
        if (mine === token) data = null;
      },
    );
  };

  load();
  const offs = [
    useEventPrefs.subscribe((s, p) => {
      if (s.insiders === p.insiders) return;
      if (s.insiders) load();
      else {
        token++;
        data = null;
        apply();
      }
    }),
    session.view.subscribe((s, p) => {
      if (s.symbol !== p.symbol) load();
    }),
    onInsidersInvalidated(load),
    useReplayStore.subscribe((s, p) => {
      if (s.status !== p.status || s.next !== p.next || s.chartId !== p.chartId) apply();
    }),
  ];
  return () => {
    disposed = true;
    token++;
    offs.forEach((off) => off());
    chart.setMarkers(INSIDER_GROUP, []);
  };
}

/** Keep `chart`'s event markers in sync with the symbol, the toggles and the replay clock. */
export function attachEvents(session: Pick<ChartSession, 'id' | 'chart' | 'view'>): () => void {
  const { chart } = session;
  let data: EventsResponse | null = null;
  let token = 0;
  let disposed = false;

  const apply = () => {
    if (disposed) return;
    const replay = useReplayStore.getState();
    // On the replay chart, only events the replay clock has passed (other charts show all).
    const replaying =
      replay.status !== 'off' && Number.isFinite(replay.next) && replay.chartId === session.id;
    const before = replaying ? replay.next : Infinity;
    chart.setMarkers(EVENT_GROUP, buildEventMarkers(data, useEventPrefs.getState(), before));
  };

  const load = () => {
    const symbol = session.view.getState().symbol;
    const mine = ++token;
    data = null;
    apply();
    // No events exist for an expression or spread.
    if (isExpressionSymbol(symbol)) return;
    fetchEvents(symbol).then(
      (res) => {
        if (mine !== token) return;
        data = res;
        apply();
      },
      () => {
        // Unknown symbol or provider down: the chart simply has no event markers
        // (the Details panel shows the error for the same request).
        if (mine === token) data = null;
      },
    );
  };

  load();
  const detachInsiders = attachInsiders(session);
  const offs = [
    useEventPrefs.subscribe(apply),
    session.view.subscribe((s, p) => {
      if (s.symbol !== p.symbol) load();
    }),
    useReplayStore.subscribe((s, p) => {
      if (s.status !== p.status || s.next !== p.next || s.chartId !== p.chartId) apply();
    }),
  ];
  return () => {
    disposed = true;
    token++;
    offs.forEach((off) => off());
    detachInsiders();
    chart.setMarkers(EVENT_GROUP, []);
  };
}
