import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Holder, HoldersResponse } from '../api/holders';
import { clearSymbolInfoCaches, holdersCache, invalidateInsiders } from './api';
import { HoldersBody, HoldersSection } from './HoldersSection';

const requestJson = vi.hoisted(() => vi.fn());
const sectionOpen = vi.hoisted(() => ({ value: true }));
const admin = vi.hoisted(() => ({ value: false }));
vi.mock('./prefs', async (orig) => ({
  ...(await orig<typeof import('./prefs')>()),
  useSectionOpen: () => [sectionOpen.value, () => undefined],
}));
vi.mock('../auth/access', () => ({ useIsAdmin: () => admin.value }));
vi.mock('../api/client', async (orig) => ({
  ...(await orig<typeof import('../api/client')>()),
  requestJson,
}));

const holder = (over: Partial<Holder>): Holder => ({
  cik: 1,
  name: 'Vanguard Group',
  shares: 1_200_000,
  value: 300_000_000,
  prev_shares: 1_000_000,
  change: 200_000,
  change_pct: 20,
  status: 'added',
  ...over,
});

const SUMMARY = {
  holders: 5200,
  holders_prev: 5100,
  shares: 8_000_000_000,
  shares_prev: 7_900_000_000,
  value: 2e12,
  new: 120,
  closed: 80,
  increased: 2000,
  decreased: 1800,
};

async function render(res: Partial<HoldersResponse>, admin_ = false): Promise<string> {
  admin.value = admin_;
  holdersCache.clear();
  requestJson.mockResolvedValue({ symbol: 'AAPL', status: 'ok', ...res });
  await holdersCache.get('AAPL');
  return renderToStaticMarkup(<HoldersSection symbol="AAPL" />);
}

describe('HoldersSection', () => {
  beforeEach(() => {
    clearSymbolInfoCaches();
    requestJson.mockReset();
    sectionOpen.value = true;
    admin.value = false;
  });

  it('is collapsed by default and asks for nothing', () => {
    sectionOpen.value = false;
    const out = renderToStaticMarkup(<HoldersSection symbol="AAPL" />);
    expect(out).toContain('Institutional holders');
    expect(out).not.toContain('si-holders-body');
    expect(requestJson).not.toHaveBeenCalled();
  });

  it('renders period, summary, chips and an accessible table', async () => {
    const out = await render({
      period: '2026-09-30',
      prev_period: '2026-06-30',
      cusip_source: '13g',
      summary: SUMMARY,
      holders: [
        holder({}),
        holder({
          cik: 2,
          name: 'NewCo',
          status: 'new',
          prev_shares: null,
          change: 5,
          change_pct: null,
        }),
        holder({ cik: 3, name: 'Cutter', status: 'reduced', change: -10, change_pct: -5 }),
      ],
      closed: [{ cik: 9, name: 'Gone LP', prev_shares: 400_000 }],
    });
    expect(out).toContain('13F · as of Sep 30, 2026');
    expect(out).not.toContain('si-holders-approx');
    expect(out).toContain('5,200 holders');
    expect(out).toContain('120 new');
    expect(out).toContain('80 closed');
    expect(out).toContain('aria-label="Institutional holders"');
    expect(out).toContain('scope="col"');
    for (const c of ['added', 'reduced', 'new', 'closed'])
      expect(out).toContain(`data-chip="${c}"`);
    expect(out.match(/si-holders-row/g)).toHaveLength(3);
    expect(out).toContain('+200.00K');
    expect(out).toContain('+20.0%');
    expect(out).toContain('si-hold-new');
    expect(out).toContain('13F: long US equity positions');
  });

  it('flags a name match as approximate with an explanation', async () => {
    const out = await render({
      period: '2026-09-30',
      cusip_source: 'name',
      summary: SUMMARY,
      holders: [holder({})],
    });
    expect(out).toContain('si-holders-approx');
    expect(out).toContain('issuer name');
  });

  it('shows no deltas without a previous period, and the approx tip for ambiguous', async () => {
    const out = await render({
      period: '2026-09-30',
      prev_period: null,
      cusip_source: 'ambiguous',
      summary: { ...SUMMARY, holders_prev: 0, shares_prev: 0 },
      holders: [],
    });
    expect(out).not.toContain('(+');
    expect(out).not.toContain('si-holders-shares-delta');
    expect(out).toContain('Share class uncertain');
    const withPrev = await render({
      period: '2026-09-30',
      prev_period: '2026-06-30',
      summary: SUMMARY,
      holders: [],
    });
    expect(withPrev).toContain('si-holders-shares-delta');
    expect(withPrev).toContain('managers yet to file');
  });

  it('shows the share of outstanding shares only when known', () => {
    const res = {
      data: { symbol: 'AAPL', status: 'ok', period: '2026-09-30', summary: SUMMARY, holders: [] },
      error: null,
      unsupported: false,
      loading: false,
      retry: () => undefined,
    } as never;
    const withOut = renderToStaticMarkup(
      <HoldersBody symbol="AAPL" res={res} outstanding={16_000_000_000} />,
    );
    expect(withOut).toContain('50% of shares outstanding');
    expect(renderToStaticMarkup(<HoldersBody symbol="AAPL" res={res} />)).not.toContain(
      'outstanding',
    );
  });

  it('shows 10 rows then "Show all"', async () => {
    const holders = Array.from({ length: 14 }, (_, i) => holder({ cik: i, name: `M${i}` }));
    const out = await render({ period: '2026-09-30', summary: SUMMARY, holders });
    expect(out.match(/si-holders-row/g)).toHaveLength(10);
    expect(out).toContain('Show all 14');
  });

  it('explains the other states, with the admin hint for admins', async () => {
    expect(await render({ status: 'unsupported' })).toContain('US-listed');
    expect(await render({ status: 'unmapped' })).toContain('si-holders-unmapped');
    expect(await render({ status: 'no_data' })).toContain('si-holders-nodata');
    const nc = await render({ status: 'not_configured' });
    expect(nc).toContain('Ask an admin');
    expect(await render({ status: 'not_configured' }, true)).toContain(
      'Settings → Server → SEC EDGAR',
    );
    const off = await render({ status: 'disabled' });
    expect(off).toContain('Ask an admin to enable');
    const offAdmin = await render({ status: 'disabled' }, true);
    expect(offAdmin).toContain('Settings → Server → SEC EDGAR');
  });

  it('is dropped from the cache on invalidate', async () => {
    await render({ status: 'ok' });
    expect(holdersCache.peek('AAPL')).toBeDefined();
    invalidateInsiders();
    expect(holdersCache.peek('AAPL')).toBeUndefined();
  });
});
