import { CalendarDays } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { errorMessage } from '../api/client';
import { commands } from '../commands/registry';
import { useT, type MessageKey } from '../i18n';
import { fmtCap, fmtPrice } from '../sidebar/format';
import { useNow } from '../sidebar/hooks';
import { useChartView } from '../store/chartView';
import {
  CALENDAR_KINDS,
  CALENDAR_RANGES,
  CALENDAR_SCOPES,
  cachedCalendar,
  fetchCalendar,
  type CalendarKind,
  type CalendarResponse,
  type CalendarScope,
} from './api';
import { groupByDay, type DayGroup } from './days';
import { useCalendarPrefs } from './prefs';
import './calendar.css';

const SCOPE_KEYS: Record<CalendarScope, MessageKey> = {
  watchlists: 'calendar.scope.watchlists',
  stocks: 'calendar.scope.stocks',
  etfs: 'calendar.scope.etfs',
  crypto: 'calendar.scope.crypto',
  commodities: 'calendar.scope.commodities',
};

const KIND_KEYS: Record<CalendarKind, MessageKey> = {
  earnings: 'calendar.kind.earnings',
  dividend: 'calendar.kind.dividend',
};

const LIMIT = 500;

interface State {
  key: string;
  data?: CalendarResponse;
  error?: string;
}

/** Earnings and ex-dividend dates of the chosen scope; refetches when the filters change. */
function useCalendar(scope: CalendarScope, kinds: CalendarKind[], days: number) {
  const [nonce, setNonce] = useState(0);
  const [res, setRes] = useState<State | null>(null);
  const kindsKey = kinds.join(',');
  const key = `${scope}|${kindsKey}|${days}|${nonce}`;

  useEffect(() => {
    const ctl = new AbortController();
    const params = { scope, kinds: kindsKey.split(',') as CalendarKind[], days, limit: LIMIT };
    fetchCalendar(params, ctl.signal).then(
      (data) => !ctl.signal.aborted && setRes({ key, data }),
      (e: unknown) => !ctl.signal.aborted && setRes({ key, error: errorMessage(e) }),
    );
    return () => ctl.abort();
  }, [scope, kindsKey, days, key]);

  const current = res && res.key === key ? res : null;
  // Within the cache window the previous answer for these filters shows at once.
  const warm =
    nonce === 0
      ? cachedCalendar({ scope, kinds: kindsKey.split(',') as CalendarKind[], days, limit: LIMIT })
      : undefined;
  const data = current?.data ?? warm;
  return {
    data,
    error: current?.error ?? null,
    loading: !data && !current,
    retry: () => setNonce((n) => n + 1),
  };
}

/** "Today", "Tomorrow", else "Wed, Dec 3" (UTC date). */
function useDayLabel() {
  const t = useT();
  return (g: DayGroup): string => {
    if (g.offset === 0) return t('calendar.today');
    if (g.offset === 1) return t('calendar.tomorrow');
    return new Date(g.t * 1000).toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
  };
}

/** The day groups as lists of rows; a click opens the symbol on the chart. */
export function CalendarList({ groups, chartSymbol }: { groups: DayGroup[]; chartSymbol: string }) {
  const t = useT();
  const label = useDayLabel();
  return (
    <>
      {groups.map((g) => (
        <section key={g.day} aria-label={label(g)} data-testid={`cal-day-${g.day}`}>
          <h3 className="cal-head">
            {label(g)}
            <span className="cal-count">{g.items.length}</span>
          </h3>
          <ul className="cal-list">
            {g.items.map((it) => (
              <li key={`${it.kind}:${it.symbol}:${it.t}`}>
                <button
                  type="button"
                  className={`cal-row${it.symbol === chartSymbol ? ' current' : ''}`}
                  data-testid={`cal-row-${it.symbol}`}
                  data-kind={it.kind}
                  aria-current={it.symbol === chartSymbol ? 'true' : undefined}
                  title={it.name}
                  onClick={() => commands.execute('chart.setSymbol', it.symbol)}
                >
                  <span className="cal-sym">
                    <span className="cal-sym-text">{it.symbol}</span>
                    <span className="cal-name">{it.name}</span>
                  </span>
                  <span className="cal-badge" data-kind={it.kind}>
                    {it.kind === 'earnings'
                      ? t('calendar.badge.earnings')
                      : typeof it.yieldPct === 'number'
                        ? t('calendar.badge.exDivYield', { yield: fmtPrice(it.yieldPct, 2) })
                        : t('calendar.badge.exDiv')}
                  </span>
                  <span className="cal-cap rs-num">{fmtCap(it.mcap)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

export function CalendarPanel() {
  const t = useT();
  const scope = useCalendarPrefs((s) => s.scope);
  const kinds = useCalendarPrefs((s) => s.kinds);
  const days = useCalendarPrefs((s) => s.days);
  const chartSymbol = useChartView((s) => s.symbol);
  const now = useNow(60_000);
  const { data, error, loading, retry } = useCalendar(scope, kinds, days);
  const groups = useMemo(
    () => (data ? groupByDay(data.items, Math.floor(now / 1000)) : []),
    [data, now],
  );

  let body;
  if (loading) {
    body = (
      <div className="rs-skel-block" aria-busy="true" aria-label={t('nav.loading')}>
        {[0, 1, 2, 3].map((i) => (
          <i key={i} className="rs-skel" style={{ width: `${90 - i * 15}%` }} />
        ))}
      </div>
    );
  } else if (error && !data) {
    body = (
      <div className="rs-error cal-error" role="alert">
        <span>{t('calendar.error', { error })}</span>
        <button type="button" className="io-btn rs-error-btn" onClick={retry}>
          {t('nav.retry')}
        </button>
      </div>
    );
  } else if (groups.length === 0) {
    body = (
      <div className="rs-empty cal-empty" data-testid="cal-empty">
        <CalendarDays size={20} aria-hidden="true" />
        <div className="rs-empty-text">{t('calendar.empty')}</div>
      </div>
    );
  } else {
    body = <CalendarList groups={groups} chartSymbol={chartSymbol} />;
  }

  return (
    <div className="cal-panel" data-testid="cal-panel">
      <div className="cal-tools">
        <select
          className="io-input cal-select"
          aria-label={t('calendar.scope')}
          data-testid="cal-scope"
          value={scope}
          onChange={(e) => {
            const v = CALENDAR_SCOPES.find((s) => s === e.target.value);
            if (v) useCalendarPrefs.getState().setScope(v);
          }}
        >
          {CALENDAR_SCOPES.map((s) => (
            <option key={s} value={s}>
              {t(SCOPE_KEYS[s])}
            </option>
          ))}
        </select>
        <select
          className="io-input cal-select cal-range"
          aria-label={t('calendar.range')}
          data-testid="cal-range"
          value={days}
          onChange={(e) => useCalendarPrefs.getState().setDays(Number(e.target.value))}
        >
          {CALENDAR_RANGES.map((d) => (
            <option key={d} value={d}>
              {t('calendar.days', { count: d })}
            </option>
          ))}
        </select>
      </div>
      <div className="wl-seg" role="group" aria-label={t('calendar.kinds')}>
        {CALENDAR_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kinds.includes(k)}
            data-testid={`cal-kind-${k}`}
            onClick={() => useCalendarPrefs.getState().toggleKind(k)}
          >
            {t(KIND_KEYS[k])}
          </button>
        ))}
      </div>
      <div className="cal-body">{body}</div>
      <p className="cal-note">{t('calendar.note')}</p>
    </div>
  );
}
