import { DEFAULT_NOTIFY } from '@tickerglass/alerts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilingsResponse } from '../api/filings';
import { resetFilingAlerts, useFilingAlerts } from '../alerts/filingAlerts';
import { clearSymbolInfoCaches, filingsCache } from './api';
import { FilingAlertForm } from './FilingAlertBell';
import { FilingsSection } from './FilingsSection';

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

const filing = (over: Record<string, unknown>) => ({
  accession: '0001',
  form: '8-K',
  group: 'current',
  filed: '2026-12-02',
  accepted: null,
  report_date: null,
  description: 'Current report',
  items: ['2.02', '9.01'],
  url: 'https://www.sec.gov/Archives/edgar/data/1/000100/index',
  doc_url: 'https://www.sec.gov/Archives/edgar/data/1/000100/a.htm',
  ...over,
});

async function render(res: Partial<FilingsResponse>): Promise<string> {
  filingsCache.clear();
  requestJson.mockResolvedValue({ symbol: 'AAPL', status: 'ok', ...res });
  await filingsCache.get('AAPL'); // effects do not run in a static render
  return renderToStaticMarkup(<FilingsSection symbol="AAPL" />);
}

describe('FilingsSection', () => {
  beforeEach(() => {
    clearSymbolInfoCaches();
    requestJson.mockReset();
    sectionOpen.value = true;
  });

  it('is collapsed by default (renders no body, asks for nothing)', () => {
    sectionOpen.value = false;
    const out = renderToStaticMarkup(<FilingsSection symbol="AAPL" />);
    expect(out).toContain('SEC filings');
    expect(out).not.toContain('si-filings-body');
    expect(out).not.toContain('si-filings-bell');
    expect(requestJson).not.toHaveBeenCalled();
  });

  it('lists filings with item labels, safe links, chips and the bell', async () => {
    const out = await render({
      filings: [filing({}), filing({ accession: '2', form: '10-Q', group: 'periodic', items: [] })],
    });
    expect(out).toContain('si-filings-row');
    expect(out).toContain('Results of operations');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain('data-chip="periodic"');
    expect(out).toContain('si-filings-bell');
    expect(out).toContain('aria-label="New-filing alert for AAPL"');
  });

  it('does not link anything but https', async () => {
    const out = await render({
      filings: [filing({ url: 'javascript:alert(1)', doc_url: 'http://x' })],
    });
    expect(out).not.toContain('javascript:');
    expect(out).not.toContain('href=');
  });

  it('shows "Show all" past ten rows', async () => {
    const filings = Array.from({ length: 12 }, (_, i) => filing({ accession: String(i) }));
    const out = await render({ filings });
    expect(out.match(/si-filings-row/g)).toHaveLength(10);
    expect(out).toContain('Show all 12');
  });

  it('explains the other states without a bell', async () => {
    expect(await render({ status: 'unsupported' })).toContain('US-listed');
    const nc = await render({ status: 'not_configured' });
    expect(nc).toContain('si-filings-notconfigured');
    expect(nc).not.toContain('si-filings-bell');
    expect(await render({ filings: [] })).toContain('No filings');
    expect(await render({ filings: [filing({})], stale: true })).toContain('si-filings-stale');
  });
});

describe('FilingAlertForm', () => {
  beforeEach(() => resetFilingAlerts());

  it('a new alert offers create with the default groups checked and no remove', () => {
    const out = renderToStaticMarkup(
      <FilingAlertForm symbol="AAPL" initial={null} onDone={() => undefined} />,
    );
    expect(out).toContain('Create alert');
    expect(out).not.toContain('si-filings-remove');
    expect(out).not.toContain('Alert is active');
    expect(out).toMatch(/checked=""[^>]*\/><span>Periodic/);
    expect(out).toMatch(/checked=""[^>]*\/><span>Current/);
    expect(out).not.toMatch(/checked=""[^>]*\/><span>Proxy/);
    expect(out).toContain('Show a toast'); // the shared notify picker
  });

  it('an existing alert offers save, active and remove', () => {
    useFilingAlerts.setState({ status: 'ready' });
    const out = renderToStaticMarkup(
      <FilingAlertForm
        symbol="AAPL"
        initial={{
          id: '1',
          symbol: 'AAPL',
          groups: ['proxy'],
          notify: { ...DEFAULT_NOTIFY },
          active: true,
        }}
        onDone={() => undefined}
      />,
    );
    expect(out).toContain('Save alert');
    expect(out).toContain('si-filings-remove');
    expect(out).toContain('Alert is active');
    expect(out).toMatch(/checked=""[^>]*\/><span>Proxy/);
    expect(out).not.toMatch(/checked=""[^>]*\/><span>Periodic/);
  });
});
