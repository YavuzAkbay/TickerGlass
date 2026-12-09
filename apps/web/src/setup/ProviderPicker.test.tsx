import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FULL_CAPABILITIES, type ProviderInfo, type ProvidersResponse } from '../api/provider';
import { EnvSwitch, ProviderPicker, lockedText, selectedByText } from './ProviderPicker';
import { groupProviders, providerTags } from './providerModel';

const provider = (over: Partial<ProviderInfo>): ProviderInfo => ({
  id: 'yahoo',
  name: 'Yahoo Finance',
  description: 'Free quotes.',
  network: true,
  terms: null,
  configured: true,
  capabilities: FULL_CAPABILITIES,
  costs: {
    history: 1,
    symbolInfo: 1,
    search: 1,
    quoteBatch: 1,
    quotePerRequest: 0,
    quotePerSymbol: 0,
    events: 1,
    news: 1,
    fundamentals: 1,
  },
  budget: { ratePerMin: 60, burst: 60, daily: null },
  config: [],
  plan: null,
  ...over,
});

const twelve = provider({
  id: 'twelvedata',
  name: 'Twelve Data',
  configured: false,
  config: [
    {
      name: 'api_key',
      env: 'TWELVEDATA_API_KEY',
      label: 'API key',
      secret: true,
      required: true,
      set: false,
      value: null,
      source: null,
    },
  ],
});

const info = (over: Partial<ProvidersResponse> = {}): ProvidersResponse => ({
  active: 'yahoo',
  setting: 'MARKET_PROVIDER',
  switchable: true,
  selectedBy: 'default',
  providers: [
    provider({}),
    provider({ id: 'demo', name: 'Demo', description: 'Offline sample data.', network: false }),
    twelve,
  ],
  activeCapabilities: FULL_CAPABILITIES,
  effectiveLimits: {
    creditsPerMin: 60,
    dailyCredits: null,
    quoteTtlS: 30,
    pollIntervalS: 5,
    source: 'env',
  },
  ...over,
});

const render = (i: ProvidersResponse, busy = false) =>
  renderToStaticMarkup(<ProviderPicker info={i} onUse={() => undefined} busy={busy} />);

describe('ProviderPicker', () => {
  it('groups providers: free, bring your own key, testing', () => {
    const html = render(info());
    const free = html.indexOf('Free · no account needed');
    const key = html.indexOf('Bring your own API key');
    const testing = html.indexOf('For testing');
    expect(free).toBeGreaterThan(-1);
    expect(key).toBeGreaterThan(free);
    expect(testing).toBeGreaterThan(key);
    expect(html.indexOf('Yahoo Finance')).toBeLessThan(key);
    expect(html.indexOf('Twelve Data')).toBeGreaterThan(key);
    expect(html.indexOf('Twelve Data')).toBeLessThan(testing);
    expect(html.indexOf('Demo')).toBeGreaterThan(testing);
    // One row per provider, no separate Use buttons.
    expect(html).not.toContain('aria-label="Use ');
  });

  it('drops empty groups and puts the provider in use first within its group', () => {
    const groups = groupProviders({
      active: 'b',
      providers: [
        provider({ id: 'a', name: 'A' }),
        provider({ id: 'b', name: 'B' }),
        provider({ id: 'c', name: 'C' }),
      ],
    });
    expect(groups.map((g) => g.key)).toEqual(['free']);
    expect(groups[0]?.providers.map((p) => p.id)).toEqual(['b', 'a', 'c']);
  });

  it('tags each row and marks the one in use', () => {
    const html = render(info());
    expect(html).toContain('>Free<');
    expect(html).toContain('>Key needed<');
    expect(html).toContain('>Offline<');
    expect(html).toContain('In use');
    expect(html).toContain('(default)');
    expect(html).toContain('aria-current="true"');
    expect(html).not.toContain('To use it, set');
    expect(html).not.toContain('Switching is disabled');
  });

  it('tags saved and environment keys', () => {
    const withState = (source: 'app' | 'env') =>
      provider({
        id: 'k',
        name: 'K',
        config: [{ ...twelve.config[0]!, set: true, source }],
      });
    expect(providerTags(withState('app'))).toEqual(['Key saved']);
    expect(providerTags(withState('env'))).toEqual(['Key set']);
  });

  it('shows the key form for the selected provider that needs a key, never .env instructions', () => {
    // Twelve Data is the one in use here, so its form is open without a click.
    const html = render(info({ active: 'twelvedata' }));
    expect(html).toContain('type="password"');
    expect(html).toContain('Save key');
    expect(html).not.toContain('.env');
    // Unselected rows stay compact.
    expect(render(info())).not.toContain('Save key');
  });

  it('non-admins see the providers but no switching controls, key inputs or hints', () => {
    const html = renderToStaticMarkup(
      <ProviderPicker info={info({ active: 'twelvedata' })} onUse={() => undefined} readOnly />,
    );
    expect(html).toContain('Demo');
    expect(html).toContain('In use');
    expect(html).toContain('Key needed');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('To use it, set');
  });

  it('says how the provider in use was chosen', () => {
    expect(render(info({ selectedBy: 'ui' }))).toContain('(selected in app)');
    expect(render(info({ selectedBy: 'env' }))).toContain('(from MARKET_PROVIDER)');
    expect(selectedByText(info({ selectedBy: 'env' }))).toBe('from MARKET_PROVIDER');
  });

  it('disables the rows of other providers while a switch is under way', () => {
    const html = render(info(), true);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[^]*?Demo/);
  });

  it('offers a Details disclosure per row when asked', () => {
    const html = renderToStaticMarkup(
      <ProviderPicker info={info()} onUse={() => undefined} renderDetails={() => 'DETAILS'} />,
    );
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Details of Demo');
    expect(html).not.toContain('DETAILS');
  });

  it('is read-only when switching is disabled: note, neutral env instructions for the selected row', () => {
    const html = render(info({ switchable: false, active: 'demo' }));
    expect(html).toContain('Switching is disabled (PROVIDER_SWITCHING=false).');
    // The row in use needs no instructions; select another to see them.
    expect(html).not.toContain('To use it, set');
    expect(html).not.toContain('Use Demo');
    const env = renderToStaticMarkup(
      <EnvSwitch p={provider({ id: 'yahoo' })} setting="MARKET_PROVIDER" />,
    );
    expect(env).toContain('MARKET_PROVIDER=yahoo');
    expect(env).toContain('in the server environment and restart the API.');
    expect(env).not.toContain('.env');
  });

  it('is read-only on a custom provider', () => {
    const i = info({ switchable: false, active: null });
    expect(lockedText(i)).toContain('custom provider');
  });
});
