import { describe, expect, it } from 'vitest';
import { isRailExpanded, RAIL_CLOSED, railReducer, type RailEvent } from './rail-state';

const run = (...events: RailEvent[]) => events.reduce(railReducer, RAIL_CLOSED);
const expanded = (...events: RailEvent[]) => isRailExpanded(run(...events));

describe('rail overlay state', () => {
  it('opens on hover or keyboard focus and closes when it leaves', () => {
    expect(isRailExpanded(RAIL_CLOSED)).toBe(false);
    expect(expanded('hover')).toBe(true);
    expect(expanded('hover', 'leave')).toBe(false);
    expect(expanded('focus')).toBe(true);
    expect(expanded('focus', 'blur')).toBe(false);
  });

  it('stays open while either the pointer or the focus holds it', () => {
    expect(expanded('focus', 'hover', 'leave')).toBe(true);
    expect(expanded('hover', 'focus', 'blur')).toBe(true);
  });

  it('after a dismissal does not reopen until the pointer leaves and returns', () => {
    expect(expanded('hover', 'dismiss')).toBe(false);
    expect(expanded('hover', 'dismiss', 'hover')).toBe(false);
    expect(expanded('hover', 'dismiss', 'leave')).toBe(false);
    expect(expanded('hover', 'dismiss', 'leave', 'hover')).toBe(true);
  });

  it('a click before the open delay keeps it closed', () => {
    expect(expanded('dismiss', 'hover')).toBe(false);
  });

  it('does not reopen from a dismissed keyboard focus when the pointer leaves', () => {
    expect(expanded('focus', 'dismiss', 'leave')).toBe(false);
  });

  it('forgets a keyboard dismissal once focus leaves', () => {
    expect(expanded('focus', 'dismiss', 'blur', 'focus')).toBe(true);
  });
});
