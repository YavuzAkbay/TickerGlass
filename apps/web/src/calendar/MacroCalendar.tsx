import { CalendarDays } from 'lucide-react';
import { useMemo } from 'react';
import { useT, type MessageKey } from '../i18n';
import { useNow } from '../sidebar/hooks';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Skeleton } from '../ui/Skeleton';
import { CALENDAR_RANGES } from './api';
import { useDayLabel } from './dayLabel';
import {
  MACRO_IMPACTS,
  hasMacroGap,
  macroCache,
  macroQuery,
  type MacroImpact,
  type MacroResponse,
} from './macroApi';
import { groupByNyDay, nyDay, nyTime, type MacroDayGroup } from './macroDays';
import { useCalendarPrefs } from './prefs';
import { useCachedRequest } from './requestCache';

const FILTER_KEYS: Record<MacroImpact, MessageKey> = {
  low: 'calendar.macro.filter.all',
  medium: 'calendar.macro.filter.medium',
  high: 'calendar.macro.filter.high',
};

const IMPACT_KEYS: Record<MacroImpact, MessageKey> = {
  low: 'calendar.macro.impact.low',
  medium: 'calendar.macro.impact.medium',
  high: 'calendar.macro.impact.high',
};

/** The day groups as lists of rows; releases already out are dimmed. */
export function MacroList({ groups, nowSec }: { groups: MacroDayGroup[]; nowSec: number }) {
  const t = useT();
  const label = useDayLabel();
  return (
    <>
      {groups.map((g) => (
        <section key={g.day} aria-label={label(g)} data-testid={`macro-day-${g.day}`}>
          <h3 className="cal-head">
            {label(g)}
            <span className="cal-count">{g.items.length}</span>
          </h3>
          <ul className="cal-list">
            {g.items.map((it) => (
              <li
                key={`${it.source}:${it.slug}:${it.t}`}
                className={`cal-mrow${it.t < nowSec ? ' past' : ''}`}
                data-testid={`macro-row-${it.slug}`}
              >
                <span
                  className="cal-time rs-num"
                  title={t('calendar.macro.timeEt', { time: nyTime(it.t) })}
                >
                  {nyTime(it.t)}
                </span>
                <span className="cal-event">
                  <span className="cal-title" title={it.title}>
                    {it.title}
                  </span>
                  {it.period && <span className="cal-period">{it.period}</span>}
                </span>
                <span
                  className="cal-impact"
                  data-impact={it.impact}
                  title={t('calendar.macro.impactTitle', { level: t(IMPACT_KEYS[it.impact]) })}
                >
                  {t(IMPACT_KEYS[it.impact])}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

export interface MacroViewProps {
  data: MacroResponse | undefined;
  error: string | null;
  loading: boolean;
  nowSec: number;
  onRetry: () => void;
}

/** Everything under the filters: loading, error, off, empty or the list, plus the gap note. */
export function MacroView({ data, error, loading, nowSec, onRetry }: MacroViewProps) {
  const t = useT();
  const groups = useMemo(() => (data ? groupByNyDay(data.items, nowSec) : []), [data, nowSec]);

  let body;
  if (loading) {
    body = <Skeleton />;
  } else if (!data) {
    body = (
      <div className="rs-error cal-error" role="alert">
        <span>{t('calendar.error', { error: error ?? '' })}</span>
        <button type="button" className="io-btn rs-error-btn" onClick={onRetry}>
          {t('nav.retry')}
        </button>
      </div>
    );
  } else if (!data.enabled) {
    body = (
      <PanelEmpty
        icon={CalendarDays}
        title={t('calendar.macro.offTitle')}
        text={t('calendar.macro.off')}
        testId="macro-off"
      />
    );
  } else if (groups.length === 0) {
    body = (
      <PanelEmpty
        icon={CalendarDays}
        title={t('calendar.macro.emptyTitle')}
        text={t('calendar.macro.empty')}
        testId="macro-empty"
      />
    );
  } else {
    body = <MacroList groups={groups} nowSec={nowSec} />;
  }

  return (
    <>
      <div key={loading ? 'wait' : 'ready'} className={`cal-body${loading ? '' : ' io-enter'}`}>
        {body}
      </div>
      {data?.enabled && hasMacroGap(data) && (
        <p className="cal-note cal-gap" data-testid="macro-gap">
          {t('calendar.macro.gap')}
        </p>
      )}
      {data?.enabled && <p className="cal-note">{t('calendar.macro.credit')}</p>}
    </>
  );
}

export function MacroCalendar() {
  const t = useT();
  const days = useCalendarPrefs((s) => s.days);
  const impact = useCalendarPrefs((s) => s.impact);
  const now = useNow(60_000);
  const { data, error, loading, retry } = useCachedRequest(
    macroCache,
    macroQuery({ days, impact }),
    nyDay(Math.floor(now / 1000)),
  );

  return (
    <>
      <div className="cal-tools">
        <select
          className="io-input cal-select cal-range"
          aria-label={t('calendar.range')}
          data-testid="macro-range"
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
      <div className="wl-seg" role="group" aria-label={t('calendar.macro.filter')}>
        {MACRO_IMPACTS.map((level) => (
          <button
            key={level}
            type="button"
            aria-pressed={impact === level}
            data-testid={`macro-impact-${level}`}
            onClick={() => useCalendarPrefs.getState().setImpact(level)}
          >
            {t(FILTER_KEYS[level])}
          </button>
        ))}
      </div>
      <MacroView
        data={data}
        error={error}
        loading={loading}
        nowSec={Math.floor(now / 1000)}
        onRetry={retry}
      />
    </>
  );
}
