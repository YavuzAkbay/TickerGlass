import { describe, expect, it } from 'vitest';
import { peerScale } from './scale';

describe('peerScale', () => {
  it('spans min to max', () => {
    expect(peerScale([30, 10, 20, 25])).toEqual({ lo: 10, hi: 30, below: false, above: false });
  });

  it('caps an outlier at either end', () => {
    expect(peerScale([18, 20, 22, 25, 900])).toMatchObject({ hi: 25, above: true, below: false });
    expect(peerScale([-95, 8, 10, 12, 14])).toMatchObject({ lo: 8, below: true });
  });

  it('leaves few values alone, and is null without any', () => {
    expect(peerScale([1, 2, 500])).toMatchObject({ hi: 500, above: false });
    expect(peerScale([])).toBeNull();
  });
});
