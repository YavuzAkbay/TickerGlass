import { describe, expect, it } from 'vitest';
import type { Holder } from '../api/holders';
import {
  availableChips,
  changeParts,
  filterHolders,
  fmtPct,
  fmtPeriod,
  fmtSigned,
  pctChange,
  pctOfOutstanding,
  tone,
} from './holdersModel';

const h = (status: Holder['status'], over: Partial<Holder> = {}): Holder => ({
  cik: 1,
  name: 'X',
  shares: 100,
  value: 1000,
  prev_shares: 90,
  change: 10,
  change_pct: 11.1,
  status,
  ...over,
});

describe('holdersModel', () => {
  it('filters by chip; closed has no holder rows', () => {
    const list = [h('added'), h('reduced'), h('new'), h('unchanged')];
    expect(filterHolders(list, 'all')).toHaveLength(4);
    expect(filterHolders(list, 'added').map((x) => x.status)).toEqual(['added']);
    expect(filterHolders(list, 'new')).toHaveLength(1);
    expect(filterHolders(list, 'closed')).toEqual([]);
  });

  it('offers only chips with something behind them', () => {
    expect(availableChips([h('unchanged')], 0)).toEqual(['all']);
    expect(availableChips([h('added'), h('new')], 2)).toEqual(['all', 'added', 'new', 'closed']);
    expect(availableChips([], 0, { closed: 3 })).toEqual(['all', 'closed']);
  });

  it('formats signed changes and percents', () => {
    expect(fmtSigned(1_200_000)).toBe('+1.20M');
    expect(fmtSigned(-340_000)).toBe('-340.00K');
    expect(fmtSigned(0)).toBe('0');
    expect(fmtSigned(null)).toBe('—');
    expect(fmtPct(4.23)).toBe('+4.2%');
    expect(fmtPct(-12.5)).toBe('-12.5%');
    expect(fmtPct(250.4)).toBe('+250%');
    expect(fmtPct(null)).toBe('');
    expect(tone(5)).toBe('up');
    expect(tone(-5)).toBe('down');
    expect(tone(0)).toBe('');
  });

  it('a new position is a badge without a percentage', () => {
    const p = changeParts(h('new', { prev_shares: null, change: 500, change_pct: null }));
    expect(p).toMatchObject({ isNew: true, pct: '', tone: 'up' });
    expect(changeParts(h('reduced', { change: -5, change_pct: -5 }))).toMatchObject({
      isNew: false,
      tone: 'down',
      pct: '-5.0%',
    });
  });

  it('computes totals change and share of outstanding', () => {
    expect(pctChange(110, 100)).toBeCloseTo(10);
    expect(pctChange(1, 0)).toBeNull();
    expect(pctChange(1, null)).toBeNull();
    expect(pctOfOutstanding(50, 200)).toBe(25);
    expect(pctOfOutstanding(50, null)).toBeNull();
    expect(pctOfOutstanding(50, 0)).toBeNull();
  });

  it('formats the period', () => {
    expect(fmtPeriod('2026-09-30')).toBe('Sep 30, 2026');
    expect(fmtPeriod(null)).toBe('—');
    expect(fmtPeriod('soon')).toBe('soon');
  });
});
