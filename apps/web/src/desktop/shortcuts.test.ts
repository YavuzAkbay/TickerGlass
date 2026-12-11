import { describe, expect, it } from 'vitest';
import { shortcutAction } from './shortcuts';

const key = (
  k: string,
  mods: Partial<Record<'ctrl' | 'shift' | 'alt' | 'meta', boolean>> = {},
) => ({
  key: k,
  ctrlKey: !!mods.ctrl,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
  metaKey: !!mods.meta,
});

describe('desktop shortcuts', () => {
  it('maps the window shortcuts', () => {
    expect(shortcutAction(key('=', { ctrl: true }))).toBe('zoom-in');
    expect(shortcutAction(key('+', { ctrl: true, shift: true }))).toBe('zoom-in');
    expect(shortcutAction(key('-', { ctrl: true }))).toBe('zoom-out');
    expect(shortcutAction(key('0', { ctrl: true }))).toBe('zoom-reset');
    expect(shortcutAction(key('r', { ctrl: true }))).toBe('reload');
    expect(shortcutAction(key('F5'))).toBe('reload');
    expect(shortcutAction(key('F11'))).toBe('fullscreen');
    expect(shortcutAction(key(',', { ctrl: true }))).toBe('settings');
  });

  it('leaves everything else to the page', () => {
    expect(shortcutAction(key('r'))).toBeNull();
    expect(shortcutAction(key('R', { ctrl: true, shift: true }))).toBeNull();
    expect(shortcutAction(key('=', { ctrl: true, alt: true }))).toBeNull();
    expect(shortcutAction(key('0', { meta: true }))).toBeNull();
    expect(shortcutAction(key('c', { ctrl: true }))).toBeNull();
    expect(shortcutAction(key('F5', { shift: true }))).toBeNull();
  });
});
