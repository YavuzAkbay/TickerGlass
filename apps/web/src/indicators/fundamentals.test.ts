import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearJsonCache } from '../api/client';
import { FULL_CAPABILITIES, resetProviderStore, useProviderStore } from '../api/provider';
import { fetchFundamentals, fundamentalsOf } from './fundamentals';

let calls: string[] = [];
let status = 200;

beforeEach(() => {
  calls = [];
  status = 200;
  vi.stubGlobal('fetch', (url: string) => {
    calls.push(url);
    const body = status === 200 ? { financials: {} } : { detail: 'no', code: 'unsupported' };
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  });
  clearJsonCache();
  resetProviderStore();
});

afterEach(() => vi.unstubAllGlobals());

describe('fetchFundamentals', () => {
  it('fetches the statements when the provider has them', async () => {
    await expect(fetchFundamentals('AAPL')).resolves.toEqual({ financials: {} });
    expect(calls).toEqual(['/api/fundamentals/AAPL']);
  });

  it('rejects with a clear message, without a request, when the provider has no statements', async () => {
    useProviderStore.setState({
      name: 'Twelve Data',
      capabilities: { ...FULL_CAPABILITIES, fundamentalsStatements: false },
    });
    await expect(fetchFundamentals('AAPL')).rejects.toThrow('not available from Twelve Data');
    expect(calls).toEqual([]);
  });

  it('turns a 501 into the same message', async () => {
    status = 501;
    useProviderStore.setState({ name: 'Yahoo' });
    await expect(fetchFundamentals('AAPL')).rejects.toThrow('not available from Yahoo');
  });
});

describe('fundamentalsOf', () => {
  const stmt = (availableAt?: (string | null)[]) => ({
    periods: ['2024-03-31', '2024-06-30'],
    ...(availableAt ? { availableAt } : {}),
    rows: { 'Total Revenue': [1, null] },
  });

  it('carries the filing date as availability from the next day, null as NaN', () => {
    const f = fundamentalsOf({
      info: {},
      financials: { quarterly: { income: stmt(['2024-05-02', null]) } },
    })!;
    const income = f.quarterly!.income!;
    expect(income.availableAt![0]).toBe(Date.parse('2024-05-03') / 1000);
    expect(income.availableAt![1]).toBeNaN();
    expect(income.rows['Total Revenue']).toEqual([1, NaN]);
  });

  it('says when the statements are in another currency than the price', () => {
    const of = (info: { currency?: string; financialCurrency?: string }) =>
      fundamentalsOf({ info, financials: { income: stmt() } })!;
    expect(of({ currency: 'USD', financialCurrency: 'TWD' }).mixedCurrencies).toEqual({
      statements: 'TWD',
      price: 'USD',
    });
    expect(of({ currency: 'USD', financialCurrency: 'USD' })).not.toHaveProperty('mixedCurrencies');
    expect(of({ currency: 'USD' })).not.toHaveProperty('mixedCurrencies');
  });

  it('leaves availability out when the provider sends none (indicators apply the lag)', () => {
    const f = fundamentalsOf({ info: {}, financials: { income: stmt() } })!;
    expect(f.annual!.income).not.toHaveProperty('availableAt');
  });
});
