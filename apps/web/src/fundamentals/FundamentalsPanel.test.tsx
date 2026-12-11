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

import { FundamentalsPanel, StatementsTable, ValuationView } from './FundamentalsPanel';
import { PeersTab, PeersTable } from './PeersTab';
import { useFundamentalsPrefs } from './prefs';
import { statementTable } from './statements';

const D = (iso: string) => Date.parse(iso) / 1000;

const DEFAULTS = {
  tab: 'statements',
  statement: 'income',
  basis: 'annual',
  showAll: false,
} as const;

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

describe('FundamentalsPanel', () => {
  it('starts on Statements, Income, Annual and shows a loading state', () => {
    const html = renderToStaticMarkup(<FundamentalsPanel />);
    expect(html).toContain('data-testid="fund-panel"');
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="fund-tab-statements"/);
    expect(html).toContain('>Valuation<');
    expect(html).toContain('>Peers<');
    expect(html).toContain('aria-busy="true"');
  });

  it('remembers the last tab', () => {
    setPrefs({ tab: 'peers' });
    const html = renderToStaticMarkup(<FundamentalsPanel />);
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="fund-tab-peers"/);
    expect(html).not.toContain('fund-kind-income');
  });

  it('says the provider does not offer fundamentals', () => {
    provider.caps = { ...FULL_CAPABILITIES, fundamentalsStatements: false };
    const html = renderToStaticMarkup(<FundamentalsPanel />);
    expect(html).toContain('data-testid="fund-unsupported"');
    expect(html).toContain('Yahoo does not offer fundamentals');
    expect(html).not.toContain('aria-busy');
  });

  it('still shows peers when the provider has no statements', () => {
    provider.caps = { ...FULL_CAPABILITIES, fundamentalsStatements: false };
    setPrefs({ tab: 'peers' });
    const html = renderToStaticMarkup(<FundamentalsPanel />);
    expect(html).not.toContain('fund-unsupported');
  });
});

describe('StatementsTable', () => {
  const table = statementTable(
    {
      periods: ['2024-12-31', '2023-12-31'],
      rows: {
        'Total Revenue': [1_230_000_000, 1_000_000_000],
        'Gross Profit': [null, 456_000_000],
        'Net Income': [100_000_000, 50_000_000],
        'Diluted EPS': [1.5, 0.75],
        'Other Row': [7, 8],
      },
    },
    'income',
    false,
  )!;
  const html = renderToStaticMarkup(<StatementsTable table={table} currency="USD" />);

  it('shows compact amounts, newest period left, and the currency', () => {
    expect(html).toContain('>Amounts in USD<');
    expect(html.indexOf('Dec 2024')).toBeLessThan(html.indexOf('Dec 2023'));
    expect(html).toContain('>1.23B<');
    expect(html).toContain('>456M<');
    expect(html).toContain('>1.50<');
  });

  it('shows a missing value as an em dash and YoY under revenue and net income', () => {
    expect(html).toContain('>—<');
    expect(html).toContain('data-testid="fund-yoy-revenue"');
    expect(html).toContain('data-testid="fund-yoy-netIncome"');
    expect(html).toContain('>+23.0%<');
    expect(html).toContain('>+100.0%<');
    expect(html).not.toContain('fund-yoy-grossProfit');
  });

  it('leaves provider-only rows out unless asked', () => {
    expect(html).not.toContain('Other Row');
    const all = statementTable(
      { periods: ['2024-12-31'], rows: { 'Other Row': [7] } },
      'income',
      true,
    )!;
    expect(renderToStaticMarkup(<StatementsTable table={all} />)).toContain('>Other Row<');
  });
});

describe('ValuationView', () => {
  const rows = [
    {
      t: D('2023-12-31'),
      price: 80,
      values: { pe: 20, ps: 2, pb: 4, evEbitda: null, fcfYield: 5 },
    },
    {
      t: D('2024-12-31'),
      price: 100,
      values: { pe: 30, ps: 3, pb: 5, evEbitda: null, fcfYield: 4 },
    },
  ];
  const html = renderToStaticMarkup(
    <ValuationView
      rows={rows}
      current={{ pe: 24, ps: 2.4, pb: 4.8, evEbitda: 12.5, fcfYield: 4.2 }}
      basis="annual"
    />,
  );

  it('lists min / median / max over the shown periods and the current value', () => {
    const pe = html.slice(html.indexOf('fund-val-pe'), html.indexOf('fund-val-ps'));
    expect(pe).toContain('>20.0x<');
    expect(pe).toContain('>25.0x<');
    expect(pe).toContain('>30.0x<');
    expect(pe).toContain('>24.0x<');
    expect(pe).toContain('<svg');
  });

  it('shows an em dash for a multiple that cannot be derived, and a by-period table', () => {
    const ev = html.slice(html.indexOf('fund-val-evEbitda'), html.indexOf('fund-val-fcfYield'));
    expect(ev).toContain('>12.5x<');
    expect(ev).not.toContain('<svg');
    expect(html).toContain('data-testid="fund-val-periods"');
    expect(html.indexOf('Dec 2024')).toBeLessThan(html.indexOf('Dec 2023'));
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
    expect(renderToStaticMarkup(<PeersTab symbol="AAA" />)).toContain('Same industry: Software');
    peersCache.hit = { ...data, basis: 'sector' };
    expect(renderToStaticMarkup(<PeersTab symbol="AAA" />)).toContain(
      'Too few in the industry, same sector: Technology',
    );
  });

  it('shows the empty state without peers', () => {
    peersCache.hit = { ...data, basis: null, rows: [data.rows[0]!] };
    const html = renderToStaticMarkup(<PeersTab symbol="AAA" />);
    expect(html).toContain('data-testid="fund-peers-empty"');
    expect(html).toContain('No peers yet');
  });

  it('shows a loading state until the first answer', () => {
    expect(renderToStaticMarkup(<PeersTab symbol="AAA" />)).toContain('aria-busy="true"');
  });
});
