import { DEFAULT_NOTIFY } from '@tickerglass/alerts';
import { describe, expect, it } from 'vitest';
import type { Filing, FilingAlert } from '../api/filings';
import {
  alertDraft,
  availableChips,
  canSaveAlert,
  filingLogInfo,
  filingSummary,
  filterFilings,
  groupsText,
  itemLabel,
  itemLabels,
  itemList,
  safeUrl,
  toggleGroup,
} from './filingsModel';

const f = (over: Partial<Filing>): Filing => ({
  accession: 'a',
  form: '8-K',
  group: 'current',
  filed: '2026-12-01',
  accepted: null,
  report_date: null,
  description: null,
  items: null,
  url: null,
  doc_url: null,
  ...over,
});

describe('8-K items', () => {
  it('maps known items and keeps unknown ones as numbers', () => {
    expect(itemLabel('1.01')).toBe('Material agreement');
    expect(itemLabel('2.02')).toBe('Results of operations');
    expect(itemLabel('5.02')).toBe('Officer or director change');
    expect(itemLabel('7.01')).toBe('Reg FD disclosure');
    expect(itemLabel('8.01')).toBe('Other events');
    expect(itemLabel('9.01')).toBe('Financial statements and exhibits');
    expect(itemLabel('99.9')).toBe('99.9');
  });

  it('reads arrays and comma strings', () => {
    expect(itemList(['2.02', ' 9.01 '])).toEqual(['2.02', '9.01']);
    expect(itemList('2.02, 9.01,')).toEqual(['2.02', '9.01']);
    expect(itemList(null)).toEqual([]);
  });

  it('leaves out exhibits unless they are all there is', () => {
    expect(itemLabels(['2.02', '9.01'])).toEqual(['Results of operations']);
    expect(itemLabels(['9.01'])).toEqual(['Financial statements and exhibits']);
  });

  it('summarizes with item labels, else the description', () => {
    expect(filingSummary(f({ items: ['5.02', '8.01'], description: 'x' }))).toBe(
      'Officer or director change · Other events',
    );
    expect(filingSummary(f({ form: '10-Q', items: [], description: 'Quarterly report' }))).toBe(
      'Quarterly report',
    );
    expect(filingSummary(f({}))).toBe('');
  });
});

describe('filter', () => {
  const list = [f({ group: 'current' }), f({ group: 'periodic' }), f({ group: 'other' })];
  it('filters by group and keeps order', () => {
    expect(filterFilings(list, 'all')).toHaveLength(3);
    expect(filterFilings(list, 'periodic')).toEqual([list[1]]);
  });
  it('offers the groups present', () => {
    expect(availableChips(list)).toEqual(['all', 'periodic', 'current']);
  });
  it('links only https', () => {
    expect(safeUrl('https://www.sec.gov/x')).toBe('https://www.sec.gov/x');
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl('http://x')).toBeNull();
    expect(safeUrl(null)).toBeNull();
  });
});

describe('alert form', () => {
  it('starts with 10-K/10-Q and 8-K and the default delivery', () => {
    const d = alertDraft(null);
    expect(d.groups).toEqual(['periodic', 'current']);
    expect(d.notify).toEqual(DEFAULT_NOTIFY);
    expect(d.active).toBe(true);
  });
  it('starts from the saved alert', () => {
    const saved: FilingAlert = {
      id: '1',
      symbol: 'AAPL',
      groups: ['proxy', 'current'],
      notify: { ...DEFAULT_NOTIFY, telegram: true },
      active: false,
    };
    const d = alertDraft(saved);
    expect(d.groups).toEqual(['current', 'proxy']);
    expect(d.notify.telegram).toBe(true);
    expect(d.active).toBe(false);
  });
  it('toggles groups in display order and needs at least one', () => {
    expect(toggleGroup(['current'], 'periodic')).toEqual(['periodic', 'current']);
    expect(toggleGroup(['current'], 'current')).toEqual([]);
    expect(canSaveAlert({ groups: [] })).toBe(false);
    expect(canSaveAlert({ groups: ['proxy'] })).toBe(true);
    expect(groupsText(['current', 'periodic'])).toBe('Periodic, Current');
  });
});

describe('filingLogInfo', () => {
  const values = {
    form: '8-K',
    group: 'current',
    accession: '0001-26-1',
    url: 'https://www.sec.gov/a',
    items: ['2.02'],
  };
  it('reads a filing entry', () => {
    expect(filingLogInfo({ kind: 'filing', values })).toEqual({
      form: '8-K',
      group: 'current',
      accession: '0001-26-1',
      url: 'https://www.sec.gov/a',
      items: ['2.02'],
    });
  });
  it('works without the kind, and drops unsafe links', () => {
    expect(filingLogInfo({ values })?.form).toBe('8-K');
    expect(
      filingLogInfo({ kind: 'filing', values: { ...values, url: 'javascript:1' } })?.url,
    ).toBeNull();
  });
  it('ignores price alert entries', () => {
    expect(filingLogInfo({ kind: 'fired', values: { x: 1 } })).toBeNull();
    expect(filingLogInfo({ values: undefined })).toBeNull();
  });
});
