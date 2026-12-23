import { afterEach, describe, expect, it, vi } from 'vitest';
import { releaseSheet, swipeCloses } from './swipe';

describe('swipeCloses', () => {
  it('closes past the distance threshold', () => {
    expect(swipeCloses(130, 0, 600)).toBe(true);
    expect(swipeCloses(100, 0, 600)).toBe(false);
    expect(swipeCloses(70, 0, 200)).toBe(true);
  });
  it('closes on a short fast flick', () => {
    expect(swipeCloses(40, 0.8, 600)).toBe(true);
    expect(swipeCloses(10, 2, 600)).toBe(false);
  });
  it('stays open when the finger was heading back up', () => {
    expect(swipeCloses(300, -0.5, 600)).toBe(false);
  });
});

describe('releaseSheet', () => {
  afterEach(() => vi.useRealTimers());
  const dragged = () => ({ transition: 'none', translate: '0 150px' });

  it('lets a closing sheet exit from where it is, then drops the offset', () => {
    vi.useFakeTimers();
    const style = dragged();
    let atClose = {};
    releaseSheet(style, () => (atClose = { ...style }), false);
    // No snap back, and the exit transition is the stylesheet's again.
    expect(atClose).toEqual({ transition: '', translate: '0 150px' });
    expect(style.translate).toBe('0 150px');
    vi.runAllTimers();
    expect(style).toEqual({ transition: '', translate: '' });
  });

  it('snaps back a sheet that stays open', () => {
    vi.useFakeTimers();
    const style = dragged();
    releaseSheet(style, null, false);
    expect(style).toEqual({ transition: 'translate 160ms ease-out', translate: '' });
    vi.runAllTimers();
    expect(style.transition).toBe('');
  });
});
