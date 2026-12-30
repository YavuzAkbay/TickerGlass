import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FULL_CAPABILITIES, type Capabilities } from '../api/provider';
import type { PeersResponse } from '../peers/api';

const provider = vi.hoisted(() => ({ caps: null as Capabilities | null }));
vi.mock('../api/provider', async (orig) => {
  const actual = await orig<typeof import('../api/provider')>();
  return {
    ...actual,
    useCapabilities: () => provider.caps ?? actual.FULL_CAPABILITIES,
    useProviderName: () => 'Yahoo',
  };
});

// The real feed reads `location` when imported.
vi.mock('../portfolio/dailyFeed', () => ({ fetchDailyCloses: vi.fn() }));

const peersCache = vi.hoisted(() => ({ hit: undefined as PeersResponse | undefined }));
vi.mock('../peers/api', async (orig) => {
  const actual = await orig<typeof import('../peers/api')>();
  return { ...actual, cachedPeers: () => peersCache.hit };
});

import { FundamentalsPanel } from './FundamentalsPanel';
import { PeerGauges, PeersBlock, PeersTable } from './PeersBlock';
import { useFundamentalsPrefs } from './prefs';
import { StatementsBlock, StatementsTable } from './StatementsBlock';
import { statementGrid } from './statements';
import { ValuationList } from './ValuationBlock';

const D = (iso: string) => Date.parse(iso) / 1000;

const DEFAULTS = { basis: 'annual', showAll: false } as const;

/** Server rendering reads zustand's initial state, so a change must reach it as well. */
function setPrefs(patch: Partial<ReturnType<typeof useFundamentalsPrefs.getState>>) {
  useFundamentalsPrefs.setState(patch);
  Object.assign(useFundamentalsPrefs.getInitialState(), patch);
}

beforeEach(() => {
  provider.caps = null;
  peersCache.hit = undefined;
  setPrefs(DEFAULTS);
});

const PEER = { mcap: 1e9, pe: 20, fwdPe: 18, divYield: 1, perf1y: 5, chg1d: 0.2 };
const PEERS: PeersResponse = {
  symbol: 'AAA',
  sector: 'Technology',
  industry: 'Software',
  basis: 'industry',
  rows: [
    { ...PEER, symbol: 'AAA', name: 'Aaa', self: true },
    { ...PEER, symbol: 'BBB', name: 'Bbb', self: false },
  ],
};

describe('FundamentalsPanel', () => {
  it('is one page: Annual first, statements and peers loading', () => {
    const html = renderToStaticMarkup(<FundamentalsPanel />);
    expect(html).toContain('data-testid="fund-panel"');
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="fund-basis-annual"/);
    expect(html).toContain('>Against peers<');
    expect(html).toContain('aria-busy="true"');
  });

  it('says the provider does not offer fundamentals, and still shows peers', () => {
    provider.caps = { ...FULL_CAPABILITIES, fundamentalsStatements: false };
    peersCache.hit = PEERS;
    const html = renderToStaticMarkup(<FundamentalsPanel />);
    expect(html).toContain('data-testid="fund-unsupported"');
    expect(html).toContain('Yahoo does not offer fundamentals');
    expect(html).toContain('>Against peers<');
    expect(html).not.toContain('fund-basis-annual');
  });

  it('shows one empty message, not a second one for missing peers', () => {
    provider.caps = { ...FULL_CAPABILITIES, fundamentalsStatements: false };
    const html = renderToStaticMarkup(<FundamentalsPanel />);
    expect(html).toContain('data-testid="fund-unsupported"');
    expect(html).not.toContain('>Against peers<');
  });
});

describe('StatementsTable', () => {
  const res = (showAll: boolean) =>
    statementGrid(
      {
        info: {},
        financials: {
          income: {
            periods: ['2024-12-31', '2023-12-31'],
            rows: {
              'Total Revenue': [1_230_000_000, 1_000_000_000],
              'Gross Profit': [null, 456_000_000],
              'Net Income': [100_000_000, 50_000_000],
              'Diluted EPS': [1.5, 0.75],
              'Other Row': [7, 8],
            },
          },
          balance: { periods: ['2024-12-31'], rows: { 'Total Debt': [5] } },
        },
      },
      'annual',
      showAll,
    )!;
  const render = (open: string | null, showAll = false) =>
    renderToStaticMarkup(
      <StatementsTable grid={res(showAll)} open={open} onToggle={() => {}} onPlot={() => {}} />,
    );

  it('shows compact amounts, oldest period left, in statement groups', () => {
    const html = render(null);
    expect(html.indexOf('Dec 2023')).toBeLessThan(html.indexOf('Dec 2024'));
    expect(html).toContain('>1.23B<');
    expect(html).toContain('>456M<');
    expect(html).toContain('>1.50<');
    expect(html).toContain('>Income<');
    expect(html).toContain('>Balance sheet<');
  });

  it('shows a missing value as an em dash and the change on a year earlier', () => {
    const html = render(null);
    expect(html).toContain('>—<');
    expect(html).toContain('>+23.0%<');
    expect(html).toContain('>+100.0%<');
  });

  it('opens a line into its trend, with a plot button only where the chart can draw it', () => {
    const revenue = render('income:revenue');
    expect(revenue).toContain('data-testid="fund-trend-revenue"');
    expect(revenue).toContain('data-testid="fund-yoy-revenue"');
    expect(revenue).toContain('data-testid="fund-plot-revenue"');
    const gross = render('income:grossProfit');
    expect(gross).toContain('data-testid="fund-trend-grossProfit"');
    expect(gross).not.toContain('fund-plot-');
  });

  it('leaves provider-only rows out unless asked', () => {
    expect(render(null)).not.toContain('Other Row');
    expect(render(null, true)).toContain('>Other Row<');
  });
});

describe('ValuationList', () => {
  const row = (iso: string, pe: number, fcfYield: number) => ({
    t: D(iso),
    price: 100,
    values: { pe, ps: 3, pb: 5, evEbitda: null, fcfYield },
  });
  const rows = [row('2022-12-31', 20, 5), row('2023-12-31', 25, 4), row('2024-12-31', 30, 3)];
  const render = (r = rows) =>
    renderToStaticMarkup(
      <ValuationList rows={r} current={{ pe: 28, ps: 3, pb: 4, evEbitda: null, fcfYield: 4.5 }} />,
    );
  const part = (html: string, m: string, next: string) =>
    html.slice(html.indexOf(`fund-val-${m}`), html.indexOf(`fund-val-${next}`));

  it('places today on the range of the shown periods and says which way it leans', () => {
    const html = render();
    const pe = part(html, 'pe', 'ps');
    expect(pe).toContain('>20.0x<');
    expect(pe).toContain('>30.0x<');
    expect(pe).toContain('>28.0x<');
    expect(pe).toContain('median 25.0x');
    expect(pe).toContain('dearer than usual');
    // A higher yield than usual is cheaper, not dearer.
    expect(html.slice(html.indexOf('fund-val-fcfYield'))).toContain('cheaper than usual');
  });

  it('gives no verdict on fewer than three periods, and says a multiple is not there', () => {
    const html = render(rows.slice(0, 2));
    expect(html).not.toContain('than usual');
    expect(part(html, 'evEbitda', 'fcfYield')).toContain('Not available');
  });
});

describe('Peers', () => {
  const data: PeersResponse = {
    symbol: 'AAA',
    sector: 'Technology',
    industry: 'Software',
    basis: 'industry',
    rows: [
      {
        symbol: 'AAA',
        name: 'Alpha Inc',
        mcap: 2.5e12,
        pe: 30.1,
        fwdPe: null,
        divYield: 0.5,
        perf1y: 12.34,
        chg1d: -1.2,
        self: true,
      },
      {
        symbol: 'BBB',
        name: 'Beta Corp',
        mcap: 3e11,
        pe: 18,
        fwdPe: 16,
        divYield: null,
        perf1y: -5,
        chg1d: 0.4,
        self: false,
      },
    ],
  };

  it('highlights the own row and formats the columns', () => {
    const html = renderToStaticMarkup(<PeersTable data={data} />);
    expect((html.match(/<tr class="fv-peer/g) ?? []).length).toBe(2);
    expect((html.match(/fv-peer self/g) ?? []).length).toBe(1);
    expect(html).toMatch(/data-testid="fund-peer-AAA"[^>]*aria-current="true"/);
    expect(html).not.toMatch(/data-testid="fund-peer-BBB"[^>]*aria-current/);
    expect(html).toContain('>$2.5T<');
    expect(html).toContain('>$300B<');
    expect(html).toContain('>+12.3%<');
    expect(html).toContain('>−5.0%<');
    expect(html).toContain('>0.50%<');
  });

  it('names what the peers share', () => {
    peersCache.hit = data;
    expect(renderToStaticMarkup(<PeersBlock symbol="AAA" />)).toContain('Same industry: Software');
    peersCache.hit = { ...data, basis: 'sector' };
    expect(renderToStaticMarkup(<PeersBlock symbol="AAA" />)).toContain(
      'Too few in the industry, same sector: Technology',
    );
  });

  it('places the symbol among its peers and caps an outlier', () => {
    const rows = [15, 18, 20, 22, 400].map((pe, i) => ({
      ...data.rows[1]!,
      symbol: `S${i}`,
      self: i === 0,
      pe,
    }));
    const html = renderToStaticMarkup(<PeerGauges rows={rows} />);
    expect(html).toContain('22.00x or more');
    expect(html).toContain('title="S4 400.00x"');
    expect(html).not.toContain('fund-peer-gauge-divYield');
  });

  it('shows the empty state without peers', () => {
    peersCache.hit = { ...data, basis: null, rows: [data.rows[0]!] };
    const html = renderToStaticMarkup(<PeersBlock symbol="AAA" />);
    expect(html).toContain('data-testid="fund-peers-empty"');
    expect(html).toContain('No peers yet');
  });

  it('shows a loading state until the first answer', () => {
    expect(renderToStaticMarkup(<PeersBlock symbol="AAA" />)).toContain('aria-busy="true"');
  });
});

describe('StatementsBlock currency', () => {
  it('labels the amounts with the statements’ own currency', () => {
    const res = { info: { currency: 'USD', financialCurrency: 'TWD' }, financials: {} };
    const html = renderToStaticMarkup(<StatementsBlock res={res} basis="annual" />);
    expect(html).toContain('Amounts in TWD');
  });
});
