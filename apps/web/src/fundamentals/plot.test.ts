import { getIndicator } from '@tickerglass/indicators';
import { describe, expect, it } from 'vitest';
import { PLOT_INDICATORS } from './plot';

describe('PLOT_INDICATORS', () => {
  it('names registered financials indicators', () => {
    for (const id of Object.values(PLOT_INDICATORS))
      expect(getIndicator(id)?.category, id).toBe('financials');
  });
});
