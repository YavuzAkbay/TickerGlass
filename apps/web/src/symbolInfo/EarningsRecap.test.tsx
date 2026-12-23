import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSymbolInfoCaches, eventsCache } from './api';
import { EarningsRecap, EarningsView } from './EarningsRecap';
import { lastReport } from './earningsModel';

const requestJson = vi.hoisted(() => vi.fn());
const brief = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('./prefs', async (orig) => ({
  ...(await orig<typeof import('./prefs')>()),
  useSectionOpen: () => [true, () => undefined],
}));
vi.mock('../api/client', async (orig) => ({
  ...(await orig<typeof import('../api/client')>()),
  requestJson,
}));
vi.mock('../chart/feed', () => ({ feed: { getBars: vi.fn() } }));
vi.mock('../ai/BriefCard', () => ({
  BriefCard: (p: Record<string, unknown>) => {
    brief.props = p;
    return <div data-testid="brief-card" />;
  },
}));

const T_REPORT = Date.parse('2026-11-05T21:30:00Z') / 1000;

async function render(earnings: unknown[] | undefined): Promise<string> {
  requestJson.mockResolvedValue({ earnings });
  await eventsCache.get('AAPL'); // effects do not run in a static render
  return renderToStaticMarkup(<EarningsRecap symbol="AAPL" />);
}

beforeEach(() => {
  clearSymbolInfoCaches();
  brief.props = null;
  requestJson.mockReset();
});

describe('EarningsRecap', () => {
  it('renders nothing without a reported quarter', async () => {
    expect(await render(undefined)).toBe('');
    clearSymbolInfoCaches();
    expect(await render([{ t: T_REPORT, epsEstimate: 1 }])).toBe('');
  });

  it('shows the section header with date and timing once there is a report', async () => {
    const html = await render([{ t: T_REPORT, epsActual: 1.2, epsEstimate: 1 }]);
    expect(html).toContain('data-testid="si-earnings"');
    expect(html).toContain('Earnings · 2026-11-05');
    expect(html).toContain('after close');
  });
});

describe('EarningsView', () => {
  const report = lastReport(
    [{ t: T_REPORT, epsActual: 1.2, epsEstimate: 1, surprisePercent: 20 }],
    T_REPORT + 86_400,
  )!;
  const reaction = {
    day: '2026-11-06',
    priorClose: 100,
    gapPct: 8,
    dayPct: 10,
    spyDayPct: 1,
    excessPct: 9,
    drift5Pct: null,
    relVolume: 3,
    sessionOpen: false,
  };

  it('shows the stats row and hands the brief to an earnings AI card', () => {
    const html = renderToStaticMarkup(
      <EarningsView
        symbol="AAPL"
        report={report}
        reaction={reaction}
        brief="BRIEF"
        priceMissing={false}
      />,
    );
    expect(html).toContain('data-stat="eps"');
    expect(html).toContain('1.20');
    expect(html).toContain('est 1.00');
    expect(html).toContain('+10.00%');
    expect(html).toContain('3.0x');
    expect(brief.props).toMatchObject({
      purpose: 'earnings',
      brief: 'BRIEF',
      resetKey: `AAPL|${T_REPORT}`,
      question: 'Recap this earnings report.',
    });
  });

  it('hints at missing SPY data and an open session', () => {
    const html = renderToStaticMarkup(
      <EarningsView
        symbol="AAPL"
        report={report}
        reaction={{ ...reaction, sessionOpen: true }}
        brief="B"
        priceMissing={false}
        spyMissing
      />,
    );
    expect(html).toContain('SPY data unavailable');
    expect(html).toContain('intraday');
  });

  it('notes missing prices and leaves reaction chips empty', () => {
    const html = renderToStaticMarkup(
      <EarningsView symbol="AAPL" report={report} reaction={null} brief="B" priceMissing />,
    );
    expect(html).toContain('Price data unavailable');
    expect(html).toContain('data-stat="gap"');
  });
});
