import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CalendarItem, CalendarResponse } from './api';
import {
  CalendarBody,
  CalendarPanel,
  filterGroups,
  narrowedCount,
  type CalendarBodyProps,
  type FilterChoices,
  type Source,
} from './CalendarPanel';
import type { MacroItem, MacroResponse } from './macroApi';
import { useCalendarPrefs } from './prefs';

const at = (iso: string) => Date.parse(iso) / 1000;
// A Tuesday, 10:00 in New York.
const NOW = at('2026-12-01T15:00:00Z');
const DAY = at('2026-12-01T00:00:00Z');

const items: CalendarItem[] = [
  { symbol: 'AAA', name: 'Alpha Inc', kind: 'earnings', t: DAY, mcap: 2.5e12 },
  {
    symbol: 'BBB',
    name: 'Beta Corp',
    kind: 'dividend',
    t: DAY + 86_400,
    mcap: null,
    yieldPct: 3.2,
  },
  { symbol: 'CCC', name: 'Gamma Ltd', kind: 'dividend', t: DAY + 3 * 86_400, mcap: 5e9 },
];

const release = (slug: string, t: number, over: Partial<MacroItem> = {}): MacroItem => ({
  slug,
  title: slug.toUpperCase(),
  period: null,
  impact: 'high',
  t,
  source: 'bls',
  ...over,
});

const companies = (list = items): CalendarResponse => ({
  scope: 'watchlists',
  start: DAY,
  end: DAY,
  items: list,
});

const macro = (over: Partial<MacroResponse> = {}): MacroResponse => ({
  enabled: true,
  start: DAY,
  end: at('2027-03-02T05:00:00Z'),
  items: [],
  sources: [{ id: 'bls', ok: true, updatedAt: null, coveredUntil: '2027-12-31' }],
  ...over,
});

const source = <T,>(data: T | undefined, over: Partial<Source<T>> = {}): Source<T> => ({
  data,
  error: null,
  loading: false,
  retry: vi.fn(),
  ...over,
});

const view = (over: Partial<CalendarBodyProps> = {}) =>
  renderToStaticMarkup(
    <CalendarBody
      companies={source(companies())}
      economic={source(macro())}
      nowSec={NOW}
      my={{ has: (s) => s === 'AAA' }}
      actions={{
        chartSymbol: 'BBB',
        isMine: (s) => s === 'AAA',
        onOpen: vi.fn(),
        onFundamentals: vi.fn(),
      }}
      {...over}
    />,
  );

afterEach(() => vi.unstubAllGlobals());

const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;
/** The markup of the grid cell for `day`. */
const cell = (html: string, day: string) =>
  new RegExp(`<button[^>]*data-testid="cal-day-${day}"[^>]*>`).exec(html)?.[0] ?? '';

describe('CalendarBody', () => {
  it('shows the month and, under it, today with every kind of event', () => {
    const html = view({
      economic: source(
        macro({
          items: [
            release('cpi', at('2026-12-01T13:30:00Z'), { period: 'November 2026' }),
            release('fomc', at('2026-12-01T19:00:00Z'), { impact: 'medium' }),
          ],
        }),
      ),
    });
    expect(html).toContain('>December 2026<');
    expect(count(html, /data-testid="cal-day-/g)).toBe(31);
    // One tab stop.
    expect(count(html, /tabindex="0"/g)).toBe(1);
    expect(cell(html, '2026-12-01')).toContain(
      'aria-label="Tuesday, December 1, 3 events, high importance"',
    );
    expect(cell(html, '2026-12-01')).toContain('aria-current="date"');
    expect(cell(html, '2026-12-01')).toContain('aria-pressed="true"');
    expect(cell(html, '2026-12-02')).toContain('aria-label="Wednesday, December 2, 1 event"');
    expect(cell(html, '2026-12-03')).toContain('aria-label="Thursday, December 3"');
    // Today, then only the days that hold something.
    expect(count(html, /data-testid="cal-group-/g)).toBe(3);
    expect(html).toContain('>Today<');
    expect(html).toContain('>Tomorrow<');
    expect(html).toContain('>Friday, Dec 4<');
    expect(count(html, /data-testid="cal-row-/g)).toBe(3);
    expect(html).toContain('> 3.20%<');
    expect(html).toContain('cal-line cal-row current');
    expect(html).toContain('Open AAA fundamentals');
    expect(html).toContain('title="8:30 AM ET">8:30 AM<');
    expect(html).toContain('title="CPI, November 2026"');
    expect(count(html, /, High importance</g)).toBe(1);
    expect(count(html, /cal-mrow past/g)).toBe(1);
    expect(html).not.toContain('data-testid="cal-today"');
    expect(html).toContain('Earnings dates may be provider estimates.');
    expect(html).toContain('BEA, BLS, Census Bureau, Federal Reserve. Times are Eastern (ET).');
    expect(html).not.toContain('macro-gap');
  });

  it('starts the agenda at the chosen day and offers the way back', () => {
    // Server rendering reads a store's initial state, so the choice is made there.
    const initial = useCalendarPrefs.getInitialState();
    initial.day = '2026-12-03';
    const html = view();
    initial.day = null;
    expect(html).toContain('data-testid="cal-today"');
    expect(cell(html, '2026-12-03')).toContain('aria-pressed="true"');
    expect(html).toContain('>Nothing scheduled<');
    expect(count(html, /data-testid="cal-group-/g)).toBe(2);
  });

  it('says when the company dates stop at the server limit', () => {
    const many = Array.from({ length: 500 }, (_, i) => ({ ...items[0]!, symbol: `S${i}` }));
    const html = view({ companies: source(companies(many)) });
    expect(html).toContain('Company dates are listed up to Dec 1.');
    expect(html).toContain('There may be more company dates this day');
    expect(html).toContain('>Show all 500<');
    expect(count(html, /data-testid="cal-row-/g)).toBe(5);
  });

  it('shows a skeleton while loading', () => {
    expect(view({ companies: source<CalendarResponse>(undefined, { loading: true }) })).toContain(
      'aria-busy="true"',
    );
  });

  it('keeps the other source up when one fails', () => {
    const html = view({ companies: source<CalendarResponse>(undefined, { error: 'boom' }) });
    expect(html).toContain('role="alert"');
    expect(html).toContain('boom');
    expect(html).toContain('>Retry<');
    expect(html).toContain('>Nothing listed<');
  });

  it('says the economic calendar is off, with no gap note', () => {
    const html = view({
      economic: source(
        macro({
          enabled: false,
          sources: [{ id: 'bls', ok: false, updatedAt: null, coveredUntil: null }],
        }),
      ),
    });
    expect(html).toContain('turned off on this server');
    expect(html).not.toContain('Schedules:');
    expect(html).toContain('About these dates');
    expect(html).not.toContain('macro-gap');
  });

  it('flags a schedule gap', () => {
    const html = view({
      economic: source(
        macro({ sources: [{ id: 'fed', ok: false, updatedAt: null, coveredUntil: null }] }),
      ),
    });
    expect(html).toContain('data-testid="macro-gap"');
  });

  it('shows one empty state when the watchlists have nothing at all, with a way out', () => {
    const html = view({ companies: source(companies([])) });
    expect(html).toContain('data-testid="cal-bare"');
    expect(html).toContain('Show all stocks');
    expect(html).not.toContain('data-testid="cal-group-');
    // The month stays.
    expect(count(html, /data-testid="cal-day-/g)).toBe(31);
  });
});

const choices = (over: Partial<FilterChoices> = {}): FilterChoices => ({
  types: ['economic', 'earnings', 'dividend'],
  scope: 'watchlists',
  impact: 'low',
  economicOff: false,
  ...over,
});

describe('filter', () => {
  const t = (key: string) => key;
  const ids = (c: FilterChoices) => filterGroups(c, t).map((g) => g.id);

  it('counts only choices that narrow what is shown', () => {
    expect(narrowedCount(choices())).toBe(0);
    expect(narrowedCount(choices({ scope: 'etfs', impact: 'high' }))).toBe(2);
    expect(narrowedCount(choices({ types: ['economic'], scope: 'etfs' }))).toBe(1);
    expect(narrowedCount(choices({ impact: 'high', economicOff: true }))).toBe(0);
  });

  it('leaves out groups that would change nothing', () => {
    expect(ids(choices())).toEqual(['show', 'companies', 'importance']);
    expect(ids(choices({ types: ['economic'] }))).toEqual(['show', 'importance']);
    expect(ids(choices({ economicOff: true }))).toEqual(['show', 'companies']);
  });

  it('offers only lists that have company dates', () => {
    expect(filterGroups(choices(), t)[1]!.options.map((o) => o.value)).toEqual([
      'watchlists',
      'stocks',
      'etfs',
    ]);
  });

  it('writes each choice to the prefs', () => {
    const before = useCalendarPrefs.getState();
    const [show, scope, importance] = filterGroups(choices(), t);
    show!.onChange(['earnings', 'dividend']);
    scope!.onChange(['etfs']);
    importance!.onChange(['high']);
    expect(useCalendarPrefs.getState()).toMatchObject({
      types: ['earnings', 'dividend'],
      scope: 'etfs',
      impact: 'high',
    });
    useCalendarPrefs.setState(before, true);
  });
});

describe('CalendarPanel', () => {
  it('starts with nothing narrowed, one filter button and a loading state', () => {
    const html = renderToStaticMarkup(<CalendarPanel />);
    expect(html).toContain('data-testid="cal-filter"');
    expect(html).toContain('data-active="false"');
    expect(html).toContain('>Filter<');
    expect(html).toContain('aria-busy="true"');
  });
});
