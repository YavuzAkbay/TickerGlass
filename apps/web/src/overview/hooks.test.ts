import { describe, expect, it } from 'vitest';
import { loadKey, loadState } from './hooks';

describe('loadState', () => {
  it('is idle for a null key and loading until the key settles', () => {
    expect(loadState(null, loadKey(null, 0))).toEqual({ data: null, error: null, loading: false });
    expect(loadState(null, loadKey('a', 0))).toEqual({ data: null, error: null, loading: true });
  });

  it('drops an answer of another key (a stale response never shows)', () => {
    const old = { key: loadKey('a', 0)!, data: 1 };
    expect(loadState(old, loadKey('b', 0))).toMatchObject({ data: null, loading: true });
    expect(loadState(old, loadKey('a', 0))).toEqual({ data: 1, error: null, loading: false });
  });

  it('a retry changes the key, so the failure clears and loads again', () => {
    const failed = { key: loadKey('a', 0)!, error: 'boom' };
    expect(loadState(failed, loadKey('a', 0))).toMatchObject({ error: 'boom', loading: false });
    expect(loadState(failed, loadKey('a', 1))).toEqual({ data: null, error: null, loading: true });
  });
});
