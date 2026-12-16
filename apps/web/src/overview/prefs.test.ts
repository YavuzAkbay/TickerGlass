import { describe, expect, it } from 'vitest';
import { parseOverviewPrefs } from './prefs';

describe('parseOverviewPrefs', () => {
  it('keeps valid fields independently and defaults the rest', () => {
    expect(parseOverviewPrefs({ universe: 'stocks' })).toEqual({
      universe: 'stocks',
      period: '1D',
    });
    expect(parseOverviewPrefs({ period: 'YTD', universe: 42 })).toEqual({
      universe: 'sp500',
      period: 'YTD',
    });
    expect(parseOverviewPrefs('x')).toEqual({ universe: 'sp500', period: '1D' });
    expect(parseOverviewPrefs([])).toEqual({ universe: 'sp500', period: '1D' });
  });
});
