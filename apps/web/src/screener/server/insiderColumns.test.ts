import { describe, expect, it } from 'vitest';
import { groupFields } from '../rules/FieldPicker';
import { serverColumnDefs, signedCompact, signedMoney } from './columnDefs';
import type { FieldDef, ScanRow } from './types';

const row = (values: ScanRow['values']): ScanRow => ({
  symbol: 'AAA',
  name: 'AAA Inc',
  cls: 'stocks',
  group: 'Tech',
  exchange: 'NASDAQ',
  stale: false,
  values,
});

const defs = serverColumnDefs({
  cls: 'stocks',
  groupLabel: 'sector',
  capKind: 'mcap',
  symbols: [],
  groups: [],
  exchanges: [],
});
const render = (id: string, values: ScanRow['values']) =>
  defs[id]!.render({ row: row(values) } as never);

describe('insider column renderers', () => {
  it('formats signed money with tone', () => {
    expect(signedMoney(1_250_000)).toEqual({ text: '+$1.3M', className: 'up' });
    expect(signedMoney(-350_000)).toEqual({ text: '−$350,000', className: 'down' });
    expect(signedMoney(0)).toEqual({ text: '$0', className: '' });
    expect(signedMoney(null)).toEqual({ text: '', className: '' });
  });

  it('formats compact signed shares', () => {
    expect(signedCompact(1_500_000)).toBe('+1.50M');
    expect(signedCompact(-2000)).toBe('−2.00K');
    expect(signedCompact(0)).toBe('0');
  });

  it('renders columns from the row values; null is empty, 0 is shown', () => {
    expect(render('insiderNetValue90d', { insiderNetValue90d: -2_000_000 })).toMatchObject({
      text: '−$2.0M',
      className: 'down',
    });
    expect(render('insiderNetShares90d', { insiderNetShares90d: 5000 })).toMatchObject({
      text: '+5.00K',
      className: 'up',
    });
    expect(render('insiderBuyers90d', { insiderBuyers90d: 0 }).text).toBe('0');
    expect(render('insiderSellers90d', { insiderSellers90d: 3 }).text).toBe('3');
    expect(render('insiderBuyers90d', { insiderBuyers90d: null }).text).toBe('');
    expect(render('insiderNetValue90d', {}).text).toBe('');
  });
});

describe('field picker insider category', () => {
  const f = (id: string, category: FieldDef['category'], available = true): FieldDef => ({
    id,
    category,
    type: 'money',
    unit: 'USD',
    dimension: 'money',
    ops: ['>'],
    crossable: false,
    available,
    enumValues: null,
  });
  it('lists insider fields after fundamentals, hides them when unavailable', () => {
    const fields = [
      f('insiderNetValue90d', 'insider'),
      f('mcap', 'fundamental'),
      f('last', 'price'),
    ];
    expect(groupFields(fields).map(([c]) => c)).toEqual(['price', 'fundamental', 'insider']);
    expect(groupFields([f('insiderBuyers90d', 'insider', false)])).toEqual([]);
  });
});
