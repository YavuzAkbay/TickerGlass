import { describe, expect, it } from 'vitest';
import { displayDecimals, tickDecimals } from '../scale/price-ticks';
import { AXIS_TAG_H, AXIS_TAG_SUB_H, inkOn, layoutAxisTags } from './axis-tags';

describe('layoutAxisTags', () => {
  const tag = (y: number, extra = {}) => ({ y, text: '1', color: '#000000', ...extra });

  it('gives the countdown its own line under the price', () => {
    const [t] = layoutAxisTags([tag(100, { sub: '03:00', pinned: true })], 400);
    expect(t).toMatchObject({ top: 90, height: AXIS_TAG_H + AXIS_TAG_SUB_H, subAbove: false });
  });

  it('puts the countdown above the price at the bottom edge', () => {
    const [t] = layoutAxisTags([tag(385, { sub: '03:00', pinned: true })], 400);
    expect(t).toMatchObject({ top: 360, subAbove: true });
  });

  it('keeps the pinned tag level and moves others out of its way', () => {
    const [other, last] = layoutAxisTags([tag(112), tag(100, { sub: '03:00', pinned: true })], 400);
    expect(last!.top).toBe(90);
    expect(other!.top).toBeGreaterThanOrEqual(last!.top + last!.height);
  });
});

describe('inkOn', () => {
  it('picks dark text on light fills and white text on dark ones', () => {
    expect(inkOn('#34C38F')).toBe('#0F1214');
    expect(inkOn('#15191D')).toBe('#FFFFFF');
    expect(inkOn('rebeccapurple')).toBe('#FFFFFF');
  });
});

describe('displayDecimals', () => {
  it('shows cents for a stock reported with a finer tick', () => {
    expect(displayDecimals({ minTick: 0.0001, type: 'equity' }, 290.98)).toBe(2);
  });

  it('keeps the precision of low prices and FX rates', () => {
    expect(displayDecimals({ minTick: 0.0001, type: 'equity' }, 0.4213)).toBe(4);
    expect(displayDecimals({ minTick: 0.00001, type: 'currency' }, 1.08523)).toBe(5);
  });

  it('drops digits a large price cannot use', () => {
    expect(displayDecimals({ minTick: 1e-8, type: 'cryptocurrency' }, 97_000.5)).toBe(2);
    expect(displayDecimals({ minTick: 1e-10, type: 'cryptocurrency' }, 0.00001234)).toBe(9);
  });

  it('never shows more than the tick size allows', () => {
    expect(displayDecimals({ minTick: 1, type: 'futures' }, 5000)).toBe(0);
    expect(displayDecimals({ minTick: 0.01 }, undefined)).toBe(2);
  });
});

describe('tickDecimals', () => {
  it('drops decimals on whole steps and keeps cents on fractional ones', () => {
    expect(tickDecimals(0, 2)).toBe(0);
    expect(tickDecimals(1, 2)).toBe(2);
    expect(tickDecimals(4, 5)).toBe(4);
  });
});
