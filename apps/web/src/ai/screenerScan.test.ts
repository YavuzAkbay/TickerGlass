import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldDef, ScanResponse, StatusResponse } from '../screener/server/types';

const api = vi.hoisted(() => ({
  getStatus: vi.fn(),
  getFields: vi.fn(),
  getLists: vi.fn(),
  scan: vi.fn(),
  scanErrorDetail: vi.fn(),
}));
vi.mock('../screener/server/api', () => api);

const { screenerScanTool, screenerFieldsTool } = await import('./screenerTools');
const { schemasFor } = await import('./tools');

const field = (id: string, over: Partial<FieldDef> = {}): FieldDef => ({
  id,
  category: 'technical',
  type: 'number',
  unit: null,
  dimension: id,
  ops: ['>', '<', 'between'],
  crossable: false,
  available: true,
  enumValues: null,
  ...over,
});
const FIELDS = [
  field('rsi14'),
  field('last'),
  field('chg1d'),
  field('mcap'),
  field('avgDollarVol30'),
];
const ready = { reason: null } as StatusResponse;
const args = { filter: { op: 'and', rules: [{ field: 'rsi14', op: '<', value: 30 }] } };

const response = (rows: number): ScanResponse => ({
  asOf: '2026-12-01',
  computedAt: null,
  provider: 'demo',
  total: 140,
  offset: 0,
  limit: 10,
  coverage: { universe: 800, withSnapshot: 790 },
  rows: Array.from({ length: rows }, (_, i) => ({
    symbol: `S${i}`,
    name: `Name ${i}`,
    cls: 'stocks',
    group: 'Tech',
    exchange: null,
    stale: false,
    values: { rsi14: 25 + i, last: 10, chg1d: null, mcap: 1e9 },
  })),
});

beforeEach(() => {
  api.getStatus.mockReset().mockResolvedValue(ready);
  api.getFields.mockReset().mockResolvedValue({ version: 1, fields: FIELDS });
  api.getLists.mockReset().mockResolvedValue([]);
  api.scan.mockReset().mockResolvedValue(response(3));
  api.scanErrorDetail.mockReset().mockReturnValue(null);
});

describe('screener_scan', () => {
  it('runs the screen, reads back the rows and carries the spec', async () => {
    const r = await screenerScanTool(args);
    expect(r.ok).toBe(true);
    expect(r.summary).toBe('Screened stocks: 140 matches');
    expect(r.screenerSpec?.filter).toEqual(args.filter);
    const sent = api.scan.mock.calls[0]![0];
    expect(sent.limit).toBe(10);
    expect(sent.fields).toEqual(['rsi14', 'avgDollarVol30', 'last', 'chg1d', 'mcap']);
    const body = JSON.parse(r.content);
    expect(body.matches).toBe(140);
    expect(body.rows[0]).toEqual({ symbol: 'S0', name: 'Name 0', rsi14: 25, last: 10, mcap: 1e9 });
    expect(body.note).toContain('10 of 800');
  });

  it('refuses without a snapshot, with the reason', async () => {
    api.getStatus.mockResolvedValue({ reason: 'first_run' });
    const r = await screenerScanTool(args);
    expect(r.ok).toBe(false);
    expect(r.screenerSpec).toBeUndefined();
    expect(JSON.parse(r.content).error).toContain('no snapshot');
    expect(api.scan).not.toHaveBeenCalled();
  });

  it('returns validation problems and never scans', async () => {
    const r = await screenerScanTool({
      filter: { op: 'and', rules: [{ field: 'rsi', op: '<', value: 1 }] },
    });
    expect(r.ok).toBe(false);
    expect(JSON.parse(r.content).error).toContain('rsi14');
    expect(api.scan).not.toHaveBeenCalled();
  });

  it('passes the server 422 back to the model', async () => {
    api.scan.mockRejectedValue(new Error('422'));
    api.scanErrorDetail.mockReturnValue({
      code: 'bad_value',
      message: 'value out of range',
      path: 'rules[0]',
    });
    const r = await screenerScanTool(args);
    expect(r.ok).toBe(false);
    expect(JSON.parse(r.content).error).toContain('value out of range (at rules[0])');
  });
});

describe('screener_fields', () => {
  it('lists the fields', async () => {
    const r = await screenerFieldsTool({});
    expect(r.ok).toBe(true);
    expect(JSON.parse(r.content).categories.technical).toHaveLength(5);
  });
});

describe('tiers', () => {
  const names = (tier: 'basic' | 'standard' | 'full', actions: boolean) =>
    schemasFor(tier, actions).map((t) => t.function.name);

  it('offers the screener tools from Standard up, even with chart changes off', () => {
    expect(names('basic', true)).not.toContain('screener_scan');
    for (const tier of ['standard', 'full'] as const) {
      expect(names(tier, false)).toEqual(
        expect.arrayContaining(['screener_fields', 'screener_scan']),
      );
      expect(names(tier, true)).toContain('screener_scan');
    }
  });
});
