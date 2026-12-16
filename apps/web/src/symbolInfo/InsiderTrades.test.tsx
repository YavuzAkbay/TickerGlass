import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InsidersResponse } from '../api/insiders';
import { clearSymbolInfoCaches, insidersCache } from './api';
import { InsiderTrades } from './InsiderTrades';

const requestJson = vi.hoisted(() => vi.fn());
const sectionOpen = vi.hoisted(() => ({ value: true }));
// A static render reads the store's initial state, so the open state is stubbed.
vi.mock('./prefs', async (orig) => ({
  ...(await orig<typeof import('./prefs')>()),
  useSectionOpen: () => [sectionOpen.value, () => undefined],
}));
vi.mock('../api/client', async (orig) => ({
  ...(await orig<typeof import('../api/client')>()),
  requestJson,
}));

const row = {
  accession: '0001',
  filed: '2026-12-02',
  date: '2026-12-01',
  t: 1764547200,
  owner: 'Jane Doe',
  role: 'CEO',
  code: 'P',
  acquired: true,
  shares: 1000,
  price: 10,
  value: 10000,
  owned_after: 5000,
  derivative: false,
  url: 'https://www.sec.gov/Archives/edgar/data/1/000100',
};

async function render(res: Partial<InsidersResponse>): Promise<string> {
  requestJson.mockResolvedValue({ symbol: 'AAPL', status: 'ok', ...res });
  await insidersCache.get('AAPL'); // effects do not run in a static render
  return renderToStaticMarkup(<InsiderTrades symbol="AAPL" />);
}

describe('InsiderTrades', () => {
  beforeEach(() => {
    clearSymbolInfoCaches();
    requestJson.mockReset();
    sectionOpen.value = true;
  });

  it('is collapsed by default (renders no body, asks for nothing)', () => {
    sectionOpen.value = false;
    const out = renderToStaticMarkup(<InsiderTrades symbol="AAPL" />);
    expect(out).toContain('Insider trades');
    expect(out).not.toContain('si-insiders-body');
    expect(requestJson).not.toHaveBeenCalled();
  });

  it('renders the summary and a row with a safe filing link', async () => {
    const out = await render({
      trades: [row],
      summary: {
        days: 90,
        buys: 1,
        sells: 0,
        buy_shares: 1000,
        sell_shares: 0,
        buy_value: 10000,
        sell_value: 0,
        net_value: 10000,
        buyers: 1,
        sellers: 0,
      },
    });
    expect(out).toContain('Net buying $10.00K (90d)');
    expect(out).toContain('Jane Doe');
    expect(out).toContain('1 buyer · 0 sellers');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain('Open-market only');
  });

  it('hides non open-market rows by default', async () => {
    const out = await render({ trades: [{ ...row, code: 'A' }], summary: null });
    expect(out).toContain('No insider trades');
  });

  it('explains unsupported and not configured', async () => {
    expect(await render({ status: 'unsupported' })).toContain('US-listed');
    clearSymbolInfoCaches();
    expect(await render({ status: 'not_configured' })).toContain('si-insiders-notconfigured');
  });

  it('tones only open-market rows and labels the table', async () => {
    const out = await render({
      trades: [row, { ...row, code: 'F', acquired: false, accession: '9' }],
      summary: null,
    });
    expect(out).toContain('aria-label="Insider transactions"');
    expect(out).toContain('<td class="up">');
    expect(out).not.toContain('<td class="down">');
  });

  it('flags stale data', async () => {
    const out = await render({ trades: [row], stale: true });
    expect(out).toContain('si-insiders-stale');
  });
});
