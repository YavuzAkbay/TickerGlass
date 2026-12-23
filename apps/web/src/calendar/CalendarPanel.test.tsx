import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CalendarList, CalendarPanel } from './CalendarPanel';
import type { CalendarItem } from './api';
import { groupByDay } from './days';

const NOW = Date.UTC(2026, 11, 1, 15) / 1000;
const DAY = Date.UTC(2026, 11, 1) / 1000;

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

describe('CalendarList', () => {
  const html = renderToStaticMarkup(
    <CalendarList groups={groupByDay(items, NOW)} chartSymbol="BBB" />,
  );

  it('groups rows under Today, Tomorrow and a weekday date', () => {
    expect(html).toContain('>Today<');
    expect(html).toContain('>Tomorrow<');
    expect(html).toContain('Fri, Dec 4');
    expect((html.match(/class="cal-row/g) ?? []).length).toBe(3);
  });

  it('badges earnings and ex-dividend with yield, and marks the chart symbol', () => {
    expect(html).toContain('>Earnings<');
    expect(html).toContain('>Ex-div 3.20%<');
    expect(html).toContain('>Ex-div<');
    expect(html).toContain('>$2.5T<');
    expect(html).toContain('cal-row current');
    expect((html.match(/cal-row current/g) ?? []).length).toBe(1);
  });
});

describe('CalendarPanel', () => {
  it('starts on Watchlists with both kinds on and shows a loading state', () => {
    const html = renderToStaticMarkup(<CalendarPanel />);
    expect(html).toContain('<option value="watchlists" selected="">Watchlists</option>');
    expect(html).toContain('<option value="30" selected="">30 days</option>');
    // Both kinds and the Companies view.
    expect((html.match(/aria-pressed="true"/g) ?? []).length).toBe(3);
    expect(html).toMatch(/aria-pressed="true" data-testid="cal-view-companies"/);
    expect(html).toContain('aria-busy="true"');
  });
});
