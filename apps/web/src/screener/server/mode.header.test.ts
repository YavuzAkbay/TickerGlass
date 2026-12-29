import { describe, expect, it } from 'vitest';
import { isOutOfDate, shortDay } from './mode';
import type { StatusResponse } from './types';

const status = (fresh: number, stale: number) =>
  ({ coverage: { tracked: 4, fresh, stale, failed: 0, tombstoned: 0 } }) as StatusResponse;

describe('header snapshot wording', () => {
  it('shortens the snapshot date without shifting the day', () => {
    expect(shortDay('2026-11-05')).toBe('Nov 5');
    expect(shortDay('2026-01')).toBe('Jan 1');
    expect(shortDay('soon')).toBe('soon');
  });

  it('warns only when nothing is current', () => {
    expect(isOutOfDate(status(0, 4))).toBe(true);
    expect(isOutOfDate(status(3, 1))).toBe(false);
    expect(isOutOfDate(status(0, 0))).toBe(false);
  });
});
