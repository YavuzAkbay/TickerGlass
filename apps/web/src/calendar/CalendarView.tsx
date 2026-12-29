/** The month view's parts: the month row, the month grid and the agenda's days. */
import { ChevronLeft, ChevronRight, Landmark } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useT, type MessageKey } from '../i18n';
import { fmtPrice } from '../sidebar/format';
import type { CalendarItem } from './api';
import type { MacroItem } from './macroApi';
import { nyTime } from './macroDays';
import {
  NO_EVENTS,
  addDays,
  cellEntries,
  coverage,
  eventCount,
  firstDay,
  monthOf,
  moveDay,
  pageGrid,
  rankCompanies,
  weekStart,
  type Coverage,
  type DayEvents,
} from './month';

/** Companies shown per day before "Show all". */
export const DAY_LIMIT = 5;
/** Lines of a day in the large calendar before "+4 more". */
const CELL_LINES = 3;
/** Any Monday: the weekday names are read off the week that starts on it. */
const A_MONDAY = '2024-01-01';

/** `day` is a date without a time, so it is always formatted in UTC. */
export const fmtDay = (day: string, options: Intl.DateTimeFormatOptions): string =>
  new Date(day).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });

export interface MonthRowProps {
  months: string[];
  month: string;
  today: string;
  /** Another day or month than today's is showing. */
  away: boolean;
  onMonth: (month: string) => void;
  onToday: () => void;
  children?: ReactNode;
}

export function MonthRow({
  months,
  month,
  today,
  away,
  onMonth,
  onToday,
  children,
}: MonthRowProps) {
  const t = useT();
  const next = useRef<HTMLButtonElement>(null);
  const index = months.indexOf(month);
  const end = pageGrid(month, today).at(-1)?.at(-1);
  const arrow = (to: number, key: MessageKey, testId: string, icon: ReactNode) => {
    const target = months[to];
    return (
      <button
        type="button"
        ref={to > index ? next : undefined}
        className="io-icon-btn cal-page"
        aria-label={t(key)}
        title={t(key)}
        data-testid={testId}
        // Not `disabled`: focus would drop to the page at either end.
        aria-disabled={!target}
        onClick={() => target && onMonth(target)}
      >
        {icon}
      </button>
    );
  };

  return (
    <div className="cal-top">
      <h2 id="cal-month" className="cal-month" aria-live="polite" data-testid="cal-month">
        {end && monthOf(end) !== month
          ? t('clx.span', {
              from: fmtDay(firstDay(month), { month: 'long' }),
              to: fmtDay(end, { month: 'long' }),
            })
          : fmtDay(firstDay(month), { month: 'long', year: 'numeric' })}
      </h2>
      {away && (
        <button
          type="button"
          className="cal-link"
          data-testid="cal-today"
          onClick={() => {
            onToday();
            // This button goes away with the click.
            next.current?.focus();
          }}
        >
          {t('clx.today')}
        </button>
      )}
      {arrow(index - 1, 'clx.earlier', 'cal-prev', <ChevronLeft size={16} />)}
      {arrow(index + 1, 'clx.later', 'cal-next', <ChevronRight size={16} />)}
      {children}
    </div>
  );
}

export interface MonthGridProps {
  months: string[];
  month: string;
  today: string;
  selected: string;
  days: ReadonlyMap<string, DayEvents>;
  isMine: (symbol: string) => boolean;
  onSelect: (day: string) => void;
  onMonth: (month: string) => void;
}

/** One tab stop; arrows, Home, End, Page Up and Page Down move within it. */
export function MonthGrid({
  months,
  month,
  today,
  selected,
  days,
  isMine,
  onSelect,
  onMonth,
}: MonthGridProps) {
  const t = useT();
  const grid = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const moved = useRef(false);
  const weeks = pageGrid(month, today);
  const shown = weeks.flat().filter((d) => d !== null);
  const tabDay = [cursor, selected, today].find((d) => d && shown.includes(d)) ?? shown[0]!;

  useLayoutEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-day="${tabDay}"]`)?.focus();
  }, [tabDay]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const to = moveDay(e.key, tabDay, months, weekStart(today));
    if (to === null) return;
    e.preventDefault();
    if (to === tabDay) return;
    moved.current = true;
    setCursor(to);
    const paged = e.key.startsWith('Page') && monthOf(to) !== month;
    if (paged || !shown.includes(to)) onMonth(monthOf(to));
  };

  const cell = (day: string) => {
    const events = days.get(day) ?? NO_EVENTS;
    const count = eventCount(events);
    const high = events.economic.some((e) => e.impact === 'high');
    const date = fmtDay(day, { weekday: 'long', month: 'long', day: 'numeric' });
    const counted =
      count === 0 ? date : t(count === 1 ? 'clx.dayOne' : 'clx.dayMany', { day: date, count });
    const entries = cellEntries(events, isMine);
    const state = coverage(day, today, null);
    return (
      <button
        type="button"
        className={`cal-cell${day === today ? ' today' : ''}${
          state === 'past' || state === 'later' ? ' dim' : ''
        }`}
        data-day={day}
        data-testid={`cal-day-${day}`}
        tabIndex={day === tabDay ? 0 : -1}
        aria-label={high ? t('clx.dayHigh', { day: counted }) : counted}
        aria-current={day === today ? 'date' : undefined}
        aria-pressed={day === selected}
        onFocus={() => setCursor(day)}
        onClick={() => {
          setCursor(day);
          onSelect(day);
        }}
      >
        <span className="cal-num">
          {/* The first of a month that begins on this page says which one it is. */}
          {day.endsWith('-01') && monthOf(day) !== month
            ? fmtDay(day, { month: 'short', day: 'numeric' })
            : Number(day.slice(8))}
        </span>
        {count > 0 && <span className={`cal-dot${high ? ' high' : ''}`} />}
        {entries.slice(0, CELL_LINES).map((e, i) =>
          'slug' in e ? (
            <span key={i} className={`cal-entry${e.impact === 'high' ? ' high' : ''}`}>
              {e.title}
            </span>
          ) : (
            <span key={i} className="cal-entry">
              <b>{e.symbol}</b>{' '}
              <em>{t(e.kind === 'dividend' ? 'clx.cellDividend' : 'clx.cellEarnings')}</em>
            </span>
          ),
        )}
        {entries.length > CELL_LINES && (
          <span className="cal-entry cal-rest">
            {t('clx.more', { count: entries.length - CELL_LINES })}
          </span>
        )}
      </button>
    );
  };

  return (
    <div
      ref={grid}
      className="cal-grid"
      role="grid"
      aria-labelledby="cal-month"
      data-testid="cal-grid"
      onKeyDown={onKey}
    >
      <div className="cal-week cal-weekdays" role="row">
        {Array.from({ length: 7 }, (_, i) => addDays(A_MONDAY, i)).map((d) => (
          <span key={d} role="columnheader" aria-label={fmtDay(d, { weekday: 'long' })}>
            {fmtDay(d, { weekday: 'narrow' })}
          </span>
        ))}
      </div>
      {weeks.map((week, w) => (
        <div key={week.find(Boolean) ?? w} className="cal-week" role="row">
          {week.map((day, i) => (
            <div key={day ?? `blank-${i}`} role="gridcell">
              {day && cell(day)}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export interface RowActions {
  chartSymbol: string;
  isMine: (symbol: string) => boolean;
  onOpen: (symbol: string) => void;
  onFundamentals: (symbol: string) => void;
}

function EconomicRow({ item, past }: { item: MacroItem; past: boolean }) {
  const t = useT();
  const time = nyTime(item.t);
  const high = item.impact === 'high';
  return (
    <li
      className={`cal-line cal-mrow${past ? ' past' : ''}`}
      data-impact={item.impact}
      data-testid={`macro-row-${item.slug}`}
    >
      <span className="cal-when rs-num" title={t('calendar.macro.timeEt', { time })}>
        {time}
      </span>
      <span
        className="cal-title"
        title={item.period ? `${item.title}, ${item.period}` : item.title}
      >
        {item.title}
        {high && <span className="sr-only">, {t('clx.high')}</span>}
      </span>
    </li>
  );
}

function CompanyRow({ item, actions }: { item: CalendarItem; actions: RowActions }) {
  const t = useT();
  const current = item.symbol === actions.chartSymbol;
  const label = t('clx.fundamentals', { symbol: item.symbol });
  const dividend = item.kind === 'dividend';
  return (
    <li className="cal-item">
      <button
        type="button"
        className={`cal-line cal-row${current ? ' current' : ''}`}
        data-testid={`cal-row-${item.symbol}`}
        data-kind={item.kind}
        aria-current={current ? 'true' : undefined}
        title={item.name}
        onClick={() => actions.onOpen(item.symbol)}
      >
        <span className="cal-who">
          <span className="cal-sym">{item.symbol}</span>
          <span className="cal-name">{item.name}</span>
        </span>
        <span className="cal-value">
          {t(dividend ? 'clx.dividendWord' : 'calendar.kind.earnings')}
          {dividend && typeof item.yieldPct === 'number' && (
            <span className="rs-num"> {fmtPrice(item.yieldPct, 2)}%</span>
          )}
        </span>
      </button>
      <button
        type="button"
        className="io-icon-btn cal-fund"
        aria-label={label}
        title={label}
        data-testid={`cal-fund-${item.symbol}`}
        onClick={() => actions.onFundamentals(item.symbol)}
      >
        <Landmark size={14} />
      </button>
    </li>
  );
}

function Companies({ items, actions }: { items: CalendarItem[]; actions: RowActions }) {
  const t = useT();
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const ranked = rankCompanies(items, actions.isMine);
  return (
    <>
      <ul className="cal-list">
        {(all ? ranked : ranked.slice(0, DAY_LIMIT)).map((it) => (
          <CompanyRow key={`${it.symbol}:${it.kind}:${it.t}`} item={it} actions={actions} />
        ))}
      </ul>
      {ranked.length > DAY_LIMIT && (
        <button
          type="button"
          className="cal-link cal-more"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? t('clx.showFewer') : t('clx.showAll', { count: ranked.length })}
        </button>
      )}
    </>
  );
}

const COVERAGE_KEYS: Partial<Record<Coverage, MessageKey>> = {
  past: 'clx.past',
  later: 'clx.beyond',
  cut: 'clx.cut',
  partial: 'clx.partial',
};

/**
 * The line under the chosen day, if it needs one: why it is empty, or that the server left company
 * dates out. `incomplete`: a source failed.
 */
export function dayNote(
  events: DayEvents,
  state: Coverage,
  incomplete: boolean,
): MessageKey | null {
  const key = COVERAGE_KEYS[state];
  if (eventCount(events) === 0) return key ?? (incomplete ? 'clx.nothingListed' : 'clx.nothing');
  return state === 'cut' || state === 'partial' ? (key ?? null) : null;
}

export interface AgendaDayProps {
  day: string;
  today: string;
  events: DayEvents;
  note: MessageKey | null;
  nowSec: number;
  actions: RowActions;
}

export function AgendaDay({ day, today, events, note, nowSec, actions }: AgendaDayProps) {
  const t = useT();
  const heading =
    day === today
      ? t('clx.today')
      : day === addDays(today, 1)
        ? t('clx.tomorrow')
        : fmtDay(day, { weekday: 'long', month: 'short', day: 'numeric' });
  return (
    <section className="cal-group" aria-label={heading} data-testid={`cal-group-${day}`}>
      <h3 className="cal-head">{heading}</h3>
      {events.economic.length > 0 && (
        <ul className="cal-list">
          {events.economic.map((it) => (
            <EconomicRow key={`${it.source}:${it.slug}:${it.t}`} item={it} past={it.t < nowSec} />
          ))}
        </ul>
      )}
      <Companies items={events.companies} actions={actions} />
      {note && <p className="cal-blank">{t(note)}</p>}
    </section>
  );
}
