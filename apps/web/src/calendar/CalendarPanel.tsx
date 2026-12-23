import { CalendarDays } from 'lucide-react';
import { useMemo } from 'react';
import { commands } from '../commands/registry';
import { Skeleton } from '../ui/Skeleton';
import { useT, type MessageKey } from '../i18n';
import { fmtCap, fmtPrice } from '../sidebar/format';
import { useNow } from '../sidebar/hooks';
import { useChartView } from '../store/chartView';
import { PanelEmpty } from '../ui/PanelEmpty';
import {
  CALENDAR_KINDS,
  CALENDAR_RANGES,
  CALENDAR_SCOPES,
  calendarCache,
  calendarQuery,
  type CalendarKind,
  type CalendarScope,
} from './api';
import { useDayLabel } from './dayLabel';
import { groupByDay, type DayGroup } from './days';
import { MacroCalendar } from './MacroCalendar';
import { CALENDAR_VIEWS, useCalendarPrefs, type CalendarView } from './prefs';
import { useCachedRequest } from './requestCache';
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

const VIEW_KEYS: Record<CalendarView, MessageKey> = {
  companies: 'calendar.view.companies',
  economic: 'calendar.view.economic',
};

const LIMIT = 500;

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
  const view = useCalendarPrefs((s) => s.view);
  return (
    <div className="cal-panel" data-testid="cal-panel">
      <div className="wl-seg cal-view" role="group" aria-label={t('calendar.view')}>
        {CALENDAR_VIEWS.map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            data-testid={`cal-view-${v}`}
            onClick={() => useCalendarPrefs.getState().setView(v)}
          >
            {t(VIEW_KEYS[v])}
          </button>
        ))}
      </div>
      <div key={view} className="cal-view-body io-enter">
        {view === 'economic' ? <MacroCalendar /> : <CompanyCalendar />}
      </div>
    </div>
  );
}

/** Earnings and ex-dividend dates of the chosen scope. */
function CompanyCalendar() {
  const t = useT();
  const scope = useCalendarPrefs((s) => s.scope);
  const kinds = useCalendarPrefs((s) => s.kinds);
  const days = useCalendarPrefs((s) => s.days);
  const chartSymbol = useChartView((s) => s.symbol);
  const now = useNow(60_000);
  const { data, error, loading, retry } = useCachedRequest(
    calendarCache,
    calendarQuery({ scope, kinds, days, limit: LIMIT }),
    // Company dates are UTC dates: a new one refetches an open panel.
    new Date(now).toISOString().slice(0, 10),
  );
  const groups = useMemo(
    () => (data ? groupByDay(data.items, Math.floor(now / 1000)) : []),
    [data, now],
  );

  let body;
  if (loading) {
    body = <Skeleton />;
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
      <PanelEmpty
        icon={CalendarDays}
        title={t('calendar.emptyTitle')}
        text={t('calendar.empty')}
        testId="cal-empty"
      />
    );
  } else {
    body = <CalendarList groups={groups} chartSymbol={chartSymbol} />;
  }

  return (
    <>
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
      <div key={loading ? 'wait' : 'ready'} className={`cal-body${loading ? '' : ' io-enter'}`}>
        {body}
      </div>
      <p className="cal-note">{t('calendar.note')}</p>
    </>
  );
}
