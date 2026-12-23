import { describe, expect, it } from 'vitest';
import { OPT_TABS, parseOptionsPrefs } from './prefs';

describe('options prefs', () => {
  it('has the builder tab and still accepts the old stored tabs', () => {
    expect(OPT_TABS).toEqual(['chain', 'smile', 'builder']);
    expect(parseOptionsPrefs({ tab: 'chain' })).toEqual({ tab: 'chain' });
    expect(parseOptionsPrefs({ tab: 'smile', side: 'puts' })).toEqual({
      tab: 'smile',
      side: 'puts',
    });
    expect(parseOptionsPrefs({ tab: 'builder' })).toEqual({ tab: 'builder' });
  });

  it('drops unknown tabs', () => {
    expect(parseOptionsPrefs({ tab: 'greeks', showMove: true })).toEqual({ showMove: true });
  });
});
