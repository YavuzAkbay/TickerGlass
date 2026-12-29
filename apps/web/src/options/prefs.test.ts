import { describe, expect, it } from 'vitest';
import { parseOptionsPrefs } from './prefs';

describe('options prefs', () => {
  it('keeps the stored columns, smile block and side', () => {
    expect(parseOptionsPrefs({ cols: 'activity', smile: true, side: 'puts' })).toEqual({
      cols: 'activity',
      smile: true,
      side: 'puts',
    });
  });

  it('opens the smile block for someone who was on the old smile tab', () => {
    expect(parseOptionsPrefs({ tab: 'smile' })).toEqual({ smile: true });
    expect(parseOptionsPrefs({ tab: 'builder' })).toEqual({});
  });

  it('drops unknown values', () => {
    expect(parseOptionsPrefs({ cols: 'greeks', showMove: true })).toEqual({ showMove: true });
  });
});
