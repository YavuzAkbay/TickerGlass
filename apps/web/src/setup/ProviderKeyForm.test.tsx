import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import {
  FULL_CAPABILITIES,
  type ConfigField,
  type ProviderInfo,
  type ProvidersResponse,
} from '../api/provider';
import { ProviderKeyForm } from './ProviderKeyForm';
import { buildValues, keyState, removeKeys, saveKeys } from './providerModel';

const requestJson = vi.hoisted(() => vi.fn());
const clearJsonCache = vi.hoisted(() => vi.fn());
vi.mock('../api/client', async (orig) => ({
  ...(await orig<typeof import('../api/client')>()),
  requestJson,
  clearJsonCache,
}));

const keyField = (over: Partial<ConfigField> = {}): ConfigField => ({
  name: 'api_key',
  env: 'TWELVEDATA_API_KEY',
  label: 'API key',
  secret: true,
  required: true,
  set: false,
  value: null,
  source: null,
  ...over,
});

const provider = (over: Partial<ConfigField> = {}): ProviderInfo => ({
  id: 'twelvedata',
  name: 'Twelve Data',
  description: '',
  network: true,
  terms: null,
  configured: false,
  capabilities: FULL_CAPABILITIES,
  costs: {
    history: 1,
    symbolInfo: 1,
    search: 1,
    quoteBatch: 1,
    quotePerRequest: 0,
    quotePerSymbol: 1,
    events: 1,
    news: 1,
    fundamentals: 1,
  },
  budget: { ratePerMin: 8, burst: 8, daily: 800 },
  config: [keyField(over)],
  plan: null,
});

const noop = () => undefined;
const html = (p: ProviderInfo) => renderToStaticMarkup(<ProviderKeyForm p={p} onSaved={noop} />);

describe('ProviderKeyForm states', () => {
  it('shows a password input and Save key while the key is missing', () => {
    const out = html(provider());
    expect(out).toContain('type="password"');
    expect(out).toContain('API key');
    expect(out).toContain('Save key');
    expect(out).toContain('aria-label="Show api key"');
    expect(out).not.toContain('.env');
  });

  it('shows Key saved with Replace and Remove once saved in the app', () => {
    const out = html(provider({ set: true, source: 'app' }));
    expect(out).toContain('Key saved');
    expect(out).toContain('Replace');
    expect(out).toContain('Remove');
    expect(out).not.toContain('<input');
  });

  it('shows a read-only note when the server environment sets the key', () => {
    const out = html(provider({ set: true, source: 'env' }));
    expect(out).toContain('Set by server environment');
    expect(out).not.toContain('<input');
    expect(out).not.toContain('Remove');
  });

  it('renders nothing for a provider that needs no key', () => {
    const p = { ...provider(), config: [keyField({ required: false })] };
    expect(keyState(p)).toBe('none');
    expect(html(p)).toBe('');
  });
});

const freshInfo = { active: 'yahoo', providers: [] } as unknown as ProvidersResponse;

describe('saving and removing keys', () => {
  beforeEach(() => {
    requestJson.mockReset();
    clearJsonCache.mockReset();
  });

  it('builds values from the typed text and refuses an empty field', () => {
    const f = [keyField()];
    expect(buildValues(f, { api_key: '  abc ' })).toEqual({ values: { api_key: 'abc' } });
    expect(buildValues(f, { api_key: '  ' })).toEqual({ error: 'Enter the api key.' });
  });

  it('PUTs the values and returns the fresh providers answer', async () => {
    requestJson.mockResolvedValue(freshInfo);
    const p = provider();
    const r = await saveKeys(p, p.config, { api_key: 'abc' });
    expect(r).toEqual({ ok: true, info: freshInfo });
    expect(requestJson).toHaveBeenCalledWith('PUT', '/providers/twelvedata/config', {
      values: { api_key: 'abc' },
    });
    expect(clearJsonCache).toHaveBeenCalled();
  });

  it('does not call the server for an empty draft', async () => {
    const p = provider();
    expect(await saveKeys(p, p.config, {})).toEqual({ ok: false, error: 'Enter the api key.' });
    expect(requestJson).not.toHaveBeenCalled();
  });

  it('reports the server detail on failure', async () => {
    requestJson.mockRejectedValue(new ApiError('Key rejected by Twelve Data', 422));
    const p = provider();
    const r = await saveKeys(p, p.config, { api_key: 'bad' });
    expect(r).toEqual({ ok: false, error: 'Key rejected by Twelve Data' });
  });

  it('removes only the keys saved in the app, sending null', async () => {
    requestJson.mockResolvedValue(freshInfo);
    const r = await removeKeys(provider({ set: true, source: 'app' }));
    expect(r.ok).toBe(true);
    expect(requestJson).toHaveBeenCalledWith('PUT', '/providers/twelvedata/config', {
      values: { api_key: null },
    });
  });
});
