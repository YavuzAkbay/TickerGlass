import { CalendarDays, Info, ListFilter } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { commands } from '../commands/registry';
import { useT, type MessageKey } from '../i18n';
import { HeadActions } from '../navigator/headSlot';
import { useNow } from '../sidebar/hooks';
import { useChartView } from '../store/chartView';
import { useUiStore } from '../store/ui';
import { FilterMenu, type FilterGroup } from '../ui/FilterMenu';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Skeleton } from '../ui/Skeleton';
import { useIsMobile } from '../ui/useMediaQuery';
import {
  CALENDAR_KINDS,
  CALENDAR_SCOPES,
  calendarCache,
  calendarQuery,
  type CalendarResponse,
  type CalendarScope,
} from './api';
import { AgendaDay, MonthGrid, MonthRow, dayNote, fmtDay, type RowActions } from './CalendarView';
import { hasMacroGap, macroCache, macroQuery, type MacroResponse } from './macroApi';
import { nyDay } from './macroDays';
import { useMySymbols, type MySymbols } from './mine';
import { EVENT_TYPES, useCalendarPrefs, type EventType } from './prefs';
import { useCachedRequest } from './requestCache';
import {
  HORIZON_DAYS,
  NO_EVENTS,
  agendaDays,
  bucketByDay,
  coverage,
  cutoffDay,
  firstDay,
  monthOf,
  monthsFrom,
  pageGrid,
  utcDay,
} from './month';
import '../ui/section.css';
import './calendar.css';

const SCOPE_KEYS: Record<CalendarScope, MessageKey> = {
  watchlists: 'calendar.scope.watchlists',
  stocks: 'calendar.scope.stocks',
  etfs: 'calendar.scope.etfs',
};

const TYPE_KEYS: Record<EventType, MessageKey> = {
  economic: 'clx.economic',
  earnings: 'calendar.kind.earnings',
  dividend: 'clx.dividends',
};

const LIMIT = 500;

/** One source's request: what arrived, or why nothing did. */
export interface Source<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  retry: () => void;
}

export interface FilterChoices {
  types: readonly EventType[];
  scope: CalendarScope;
  impact: 'low' | 'high';
  /** The server has no economic calendar. */
  economicOff: boolean;
}

/** How many choices differ from "everything on my watchlists"; hidden ones do not count. */
export function narrowedCount(c: FilterChoices): number {
  const companies = c.types.some((k) => k !== 'economic');
  const economic = c.types.includes('economic') && !c.economicOff;
  return [
    c.types.length < EVENT_TYPES.length,
    companies && c.scope !== 'watchlists',
    economic && c.impact === 'high',
  ].filter(Boolean).length;
}

/** The menu's groups; a group that would change nothing is left out. */
export function filterGroups(c: FilterChoices, t: ReturnType<typeof useT>): FilterGroup[] {
  const prefs = useCalendarPrefs.getState;
  const groups: FilterGroup[] = [
    {
      id: 'show',
      label: t('clx.show'),
      multi: true,
      options: EVENT_TYPES.map((k) => ({ value: k, label: t(TYPE_KEYS[k]) })),
      selected: c.types,
      onChange: (next) => {
        const flipped = EVENT_TYPES.find((k) => next.includes(k) !== c.types.includes(k));
        if (flipped) prefs().toggleType(flipped);
      },
    },
  ];
  if (c.types.some((k) => k !== 'economic'))
    groups.push({
      id: 'companies',
      label: t('clx.companies'),
      options: CALENDAR_SCOPES.map((v) => ({ value: v, label: t(SCOPE_KEYS[v]) })),
      selected: [c.scope],
      onChange: ([v]) => {
        const scope = CALENDAR_SCOPES.find((x) => x === v);
        if (scope) prefs().setScope(scope);
      },
    });
  if (c.types.includes('economic') && !c.economicOff)
    groups.push({
      id: 'importance',
      multi: true,
      options: [{ value: 'high', label: t('clx.highOnly') }],
      selected: c.impact === 'high' ? ['high'] : [],
      onChange: (next) => prefs().setImpact(next.length ? 'high' : 'low'),
    });
  return groups;
}

function CalendarFilter({ economicOff }: { economicOff: boolean }) {
  const t = useT();
  const types = useCalendarPrefs((s) => s.types);
  const scope = useCalendarPrefs((s) => s.scope);
  const impact = useCalendarPrefs((s) => s.impact);
  const choices = { types, scope, impact, economicOff };
  const count = narrowedCount(choices);
  return (
    <FilterMenu
      icon={ListFilter}
      label={count ? t('clx.filterCount', { count }) : t('clx.filter')}
      title={t('clx.filterTitle')}
      active={count > 0}
      placement="bottom-end"
      testId="cal-filter"
      groups={filterGroups(choices, t)}
    />
  );
}

export interface CalendarBodyProps {
  companies: Source<CalendarResponse>;
  economic: Source<MacroResponse>;
  nowSec: number;
  my: MySymbols;
  actions: RowActions;
  /** The filter button, where the panel header does not take it (phones). */
  filter?: ReactNode;
}

/** The month and the agenda of the chosen day: stacked while docked, side by side when wide. */
export function CalendarBody({
  companies,
  economic,
  nowSec,
  my,
  actions,
  filter,
}: CalendarBodyProps) {
  const t = useT();
  const types = useCalendarPrefs((s) => s.types);
  const scope = useCalendarPrefs((s) => s.scope);
  const day = useCalendarPrefs((s) => s.day);
  const browsed = useCalendarPrefs((s) => s.month);
  const today = nyDay(nowSec);

  const wantsCompanies = types.some((k) => k !== 'economic');
  const wantsEconomic = types.includes('economic');
  const macroOff = economic.data?.enabled === false;
  const shown = useMemo(
    () => (companies.data?.items ?? []).filter((it) => types.includes(it.kind)),
    [companies.data, types],
  );
  const days = useMemo(
    () => bucketByDay(shown, wantsEconomic ? (economic.data?.items ?? []) : []),
    [shown, economic.data, wantsEconomic],
  );
  const cutoff = wantsCompanies ? cutoffDay(companies.data?.items ?? [], LIMIT) : null;

  const months = monthsFrom(today);
  // A choice from a month that has since passed follows today again.
  const selected = day && months.includes(monthOf(day)) ? day : today;
  const onFirstPage = pageGrid(monthOf(today), today).flat().includes(selected);
  const month =
    browsed && months.includes(browsed) ? browsed : monthOf(onFirstPage ? today : selected);

  const companiesFailed = wantsCompanies && !companies.data && !companies.loading;
  const economicFailed = wantsEconomic && !economic.data && !economic.loading;
  const loading = (wantsCompanies && companies.loading) || (wantsEconomic && economic.loading);
  const nothingCameIn =
    (!wantsCompanies || companiesFailed) && (!wantsEconomic || economicFailed || macroOff);
  const off = !loading && macroOff && !wantsCompanies;
  const incomplete = companiesFailed || economicFailed;
  const bare = !incomplete && days.size === 0 && wantsCompanies && scope === 'watchlists';
  const { setScope, selectDay, showMonth } = useCalendarPrefs.getState();
  const alert = (source: Source<unknown>, testId: string) => (
    <div className="rs-error cal-error" role="alert" data-testid={testId}>
      <span>{t('calendar.error', { error: source.error ?? '' })}</span>
      <button type="button" className="io-btn rs-error-btn" onClick={source.retry}>
        {t('nav.retry')}
      </button>
    </div>
  );
  const credit = wantsEconomic && economic.data?.enabled;

  if (off)
    return (
      <>
        {filter && <div className="cal-top cal-top-off">{filter}</div>}
        <PanelEmpty
          icon={CalendarDays}
          title={t('calendar.macro.offTitle')}
          text={t('calendar.macro.off')}
          testId="macro-off"
        />
      </>
    );

  return (
    <div className="cal-cols">
      <div className="cal-main">
        <MonthRow
          months={months}
          month={month}
          today={today}
          away={selected !== today || month !== monthOf(today)}
          // Another month starts at its first day, this one at today.
          onMonth={(m) => {
            selectDay(m === monthOf(today) ? null : firstDay(m));
            showMonth(m);
          }}
          onToday={() => selectDay(null)}
        >
          {filter}
        </MonthRow>
        {companiesFailed && alert(companies, 'cal-error')}
        {economicFailed && alert(economic, 'macro-error')}
        {wantsEconomic && macroOff && (
          <p className="cal-note" data-testid="macro-off">
            {t('clx.economicOff')}
          </p>
        )}
        <MonthGrid
          months={months}
          month={month}
          today={today}
          selected={selected}
          days={days}
          isMine={my.has}
          onSelect={(d) => {
            selectDay(d);
            // The page stays: a day can be on two of them.
            showMonth(month);
          }}
          onMonth={showMonth}
        />
      </div>
      <div key={selected} className="cal-side" data-testid="cal-agenda">
        {loading ? (
          <div className="cal-wait">
            <Skeleton />
          </div>
        ) : nothingCameIn ? null : bare ? (
          <PanelEmpty
            icon={CalendarDays}
            title={t('clx.empty')}
            testId="cal-bare"
            action={{
              label: t('clx.showStocks'),
              testId: 'cal-show-stocks',
              onClick: () => setScope('stocks'),
            }}
          />
        ) : (
          <div className="cal-days io-enter">
            {agendaDays(days, selected).map((d) => {
              const events = days.get(d) ?? NO_EVENTS;
              return (
                <AgendaDay
                  key={d}
                  day={d}
                  today={today}
                  events={events}
                  note={
                    d === selected ? dayNote(events, coverage(d, today, cutoff), incomplete) : null
                  }
                  nowSec={nowSec}
                  actions={actions}
                />
              );
            })}
          </div>
        )}
        <footer className="cal-foot">
          {cutoff && (
            <p className="cal-note" data-testid="cal-cut">
              {t('clx.cutNote', { date: fmtDay(cutoff, { month: 'short', day: 'numeric' }) })}
            </p>
          )}
          {credit && hasMacroGap(economic.data!) && (
            <p className="cal-note" data-testid="macro-gap">
              {t('calendar.macro.gap')}
            </p>
          )}
          {(wantsCompanies || credit) && (
            <details className="cal-about" data-testid="cal-about">
              <summary>
                <Info size={14} aria-hidden="true" />
                {t('clx.about')}
              </summary>
              {wantsCompanies && <p className="cal-note">{t('calendar.note')}</p>}
              {credit && <p className="cal-note">{t('calendar.macro.credit')}</p>}
            </details>
          )}
        </footer>
      </div>
    </div>
  );
}

function openSymbol(symbol: string): void {
  void commands.execute('chart.setSymbol', symbol);
  // The workspace covers the chart: dock so the pick is visible.
  useUiStore.getState().setNavWide(false);
}

function openFundamentals(symbol: string): void {
  void commands.execute('chart.setSymbol', symbol);
  useUiStore.getState().showNav('fundamentals');
}

export function CalendarPanel() {
  const scope = useCalendarPrefs((s) => s.scope);
  const types = useCalendarPrefs((s) => s.types);
  const impact = useCalendarPrefs((s) => s.impact);
  const chartSymbol = useChartView((s) => s.symbol);
  const phone = useIsMobile();
  const now = useNow(60_000);
  const my = useMySymbols();
  const nowSec = Math.floor(now / 1000);
  const kinds = CALENDAR_KINDS.filter((k) => types.includes(k));

  const companies = useCachedRequest(
    calendarCache,
    calendarQuery({
      scope,
      kinds: kinds.length ? kinds : CALENDAR_KINDS,
      days: HORIZON_DAYS,
      limit: LIMIT,
    }),
    // Company dates are UTC dates: a new one refetches an open panel.
    utcDay(nowSec),
  );
  const economic = useCachedRequest(
    macroCache,
    macroQuery({ days: HORIZON_DAYS, impact }),
    nyDay(nowSec),
  );
  const actions: RowActions = {
    chartSymbol,
    isMine: my.has,
    onOpen: openSymbol,
    onFundamentals: openFundamentals,
  };

  const filter = <CalendarFilter economicOff={economic.data?.enabled === false} />;

  return (
    <div className="sx cal-panel" data-testid="cal-panel">
      {!phone && <HeadActions>{filter}</HeadActions>}
      <CalendarBody
        companies={companies}
        economic={economic}
        nowSec={nowSec}
        my={my}
        actions={actions}
        {...(phone ? { filter } : {})}
      />
    </div>
  );
}
