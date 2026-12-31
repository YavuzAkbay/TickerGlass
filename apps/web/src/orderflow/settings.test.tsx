import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { saveSourceConfig, setActiveSource } from './api';
import { flowSource } from './fixtures';
import {
  checkText,
  configValues,
  connectValues,
  CryptoView,
  limitChoice,
  SourceDetail,
  sourceSummary,
  StocksView,
  StorageView,
} from './SourcesSection';

const MB = 1024 * 1024;
const noop = () => Promise.resolve();

afterEach(() => vi.unstubAllGlobals());

describe('stock sources', () => {
  it('never shows a secret or an environment variable name', () => {
    const html = renderToStaticMarkup(<SourceDetail source={flowSource()} onChanged={noop} />);
    expect(html).not.toContain('never-shown');
    expect(html).not.toContain('SECRET_ENV_NAME');
    expect(html).toContain('Saved. Leave empty to keep it.');
    expect(html).toContain('Open the login page');
    expect(html).toContain('https://login.example.com/x');
    expect(html).toContain('volume delta, CVD and footprint stay empty');
  });

  it('marks untested sources and login trouble', () => {
    const soon = flowSource({
      login: { state: 'ok', url: null, expiresAt: Math.floor(Date.now() / 1000) + 3600 },
    });
    expect(sourceSummary(soon)).toBe('of.set.loginExpiring');
    expect(sourceSummary(flowSource({ configured: false }))).toBe('of.set.notConnected');
    const html = renderToStaticMarkup(
      <StocksView data={{ active: null, sources: [soon] }} initialOpen="schwab" onChanged={noop} />,
    );
    expect(html).toContain('Not yet tested with a live account');
    expect(html).toContain('Your login ends');
    expect(html).toContain('Market data licences usually cover one person');
  });

  it('says who has to log in when the login page is not yours', () => {
    const login = { state: 'needed' as const, url: null, expiresAt: null };
    const mine = renderToStaticMarkup(
      <SourceDetail source={flowSource({ login, configured: false })} onChanged={noop} />,
    );
    expect(mine).toContain('Save your keys first');
    const theirs = renderToStaticMarkup(
      <SourceDetail source={flowSource({ login })} onChanged={noop} />,
    );
    expect(theirs).toContain('The admin who connected this has to log in');
  });

  it('sends only what was typed', () => {
    const fields = flowSource().fields;
    expect(configValues(fields, {})).toEqual({});
    expect(configValues(fields, { app_key: '' })).toEqual({});
    expect(configValues(fields, { app_key: ' k ' })).toEqual({ app_key: 'k' });
    const plain = [{ ...fields[0]!, name: 'host', secret: false }];
    expect(configValues(plain, { host: '' })).toEqual({ host: null });
  });

  it('connects a source without keys with what the form shows', () => {
    const fields = [
      { ...flowSource().fields[0]!, name: 'gateway', secret: false, required: false },
    ].map((f) => ({ ...f, value: 'https://localhost:5000' }));
    const ibkr = flowSource({ configured: false, fields });
    expect(connectValues(ibkr)).toEqual({ gateway: 'https://localhost:5000' });
    expect(connectValues({ ...ibkr, configured: true })).toEqual({});
    expect(connectValues(flowSource({ configured: false }))).toEqual({});
  });

  it('splits a warning off a checkbox label', () => {
    expect(checkText('Take over (logs out others)')).toEqual({
      title: 'Take over',
      hint: 'Logs out others.',
    });
    expect(checkText('Trust it')).toEqual({ title: 'Trust it', hint: null });
  });

  it('writes to the routes of the contract', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    await saveSourceConfig('ibkr', {}, true);
    await setActiveSource(null);
    expect(fetch.mock.calls.map(([url, init]) => [url, init.method, init.body])).toEqual([
      ['/api/orderflow/sources/ibkr/config', 'PUT', '{"values":{},"shared":true}'],
      ['/api/orderflow/sources/active', 'PUT', '{"id":null}'],
    ]);
  });
});

describe('crypto exchanges and saved trades', () => {
  it('shows each exchange with its state, read only for others than admins', () => {
    const html = renderToStaticMarkup(
      <CryptoView
        venues={[
          { id: 'okx', name: 'OKX', enabled: true, state: null },
          { id: 'kraken', name: 'Kraken', enabled: false, state: 'live' },
        ]}
        admin={false}
        busy={false}
        onToggle={() => undefined}
      />,
    );
    expect(html).toContain('Not in use');
    expect(html).toContain('Switched off');
    expect(html).toContain('Only an administrator');
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  });

  it('maps a saved limit to its choice', () => {
    expect(limitChoice(0)).toBe('0');
    expect(limitChoice(500 * MB)).toBe('500');
    expect(limitChoice(500_000_000)).toBe('500');
    expect(limitChoice(5120 * MB)).toBe('5120');
    expect(limitChoice(777 * MB)).toBe('custom');
  });

  it('shows the space used and the daily rate', () => {
    const html = renderToStaticMarkup(
      <StorageView
        storage={{
          maxBytes: 500 * MB,
          keepDays: 30,
          record: ['BTC-USD'],
          usedBytes: 12 * MB,
          oldest: 1,
          newest: 2,
          symbols: [
            { symbol: 'BTC-USD', bytes: 12 * MB, from: 1_700_000_000, to: 2, bytesPerDay: 3 * MB },
          ],
        }}
        admin
        busy={false}
        onSave={() => undefined}
        onDelete={() => undefined}
      />,
    );
    expect(html).toContain('12 MB of 500 MB');
    expect(html).toContain('about 3.0 MB a day');
    expect(html).toContain('1 GB');
    expect(html).toContain('Stop recording BTC-USD');
    expect(html).toContain('Delete saved trades');
  });
});
