import { describe, expect, it } from 'vitest';
import { buildFlow, type FlowInput, type FlowNode } from './flow';

const flow = (p: Partial<FlowInput>, width = 900) =>
  buildFlow({ revenue: 100, gross: 60, operating: 30, net: 20, ...p }, width);
const keys = (nodes: FlowNode[]) => nodes.map((n) => n.key);
const figureKeys = (p: Partial<FlowInput>, width = 900) => flow(p, width).figures.map((f) => f.key);

describe('buildFlow', () => {
  it('draws revenue down to net income with each cost', () => {
    const { diagram, figures } = flow({});
    expect(keys(diagram!.nodes)).toEqual([
      'revenue',
      'gross',
      'cogs',
      'operating',
      'opex',
      'net',
      'tax',
    ]);
    expect(diagram!.links).toHaveLength(6);
    expect(figures).toEqual([]);
    const by = Object.fromEntries(diagram!.nodes.map((n) => [n.key, n]));
    expect(by.revenue!.h).toBe(180);
    expect(by.gross!.h).toBeCloseTo(108);
    expect(by.cogs!.value).toBe(40);
    expect(by.net!.x).toBe(890);
  });

  it('keeps labels in one column apart, however thin the node', () => {
    const { diagram } = flow({ gross: 99, operating: 98, net: 0.1 });
    for (const a of diagram!.nodes)
      for (const b of diagram!.nodes)
        if (a !== b && a.x === b.x && b.y > a.y) expect(b.y - a.y).toBeGreaterThanOrEqual(34);
  });

  it('names net income at every width, and moves the last cost to the figures when narrow', () => {
    for (const width of [300, 390, 600, 1200]) {
      const { diagram } = flow({}, width);
      expect(diagram!.nodes.find((n) => n.key === 'net')!.label).not.toBeNull();
    }
    expect(figureKeys({}, 390)).toEqual(['tax']);
  });

  it('names the last kept step when narrow, also when it is not net income', () => {
    const { diagram } = flow({ net: -5 }, 390);
    expect(diagram!.nodes.find((n) => n.key === 'operating')!.label).not.toBeNull();
  });

  it('gives figures only when too narrow to label a flow', () => {
    const { diagram, figures } = flow({}, 250);
    expect(diagram).toBeNull();
    expect(figures.map((f) => f.key)).toEqual(['revenue', 'gross', 'operating', 'net']);
  });

  it('shows a net loss as a figure, not a band', () => {
    const { diagram, figures } = flow({ net: -5 });
    expect(keys(diagram!.nodes)).toEqual(['revenue', 'gross', 'cogs', 'operating', 'opex']);
    expect(figures).toEqual([{ key: 'net', value: -5 }]);
  });

  it('stops at an operating loss, even with a net gain', () => {
    const { diagram, figures } = flow({ operating: -10, net: 8 });
    expect(keys(diagram!.nodes)).toEqual(['revenue', 'gross', 'cogs']);
    expect(figures.map((f) => f.key)).toEqual(['operating', 'net']);
  });

  it('brings in other income when net income is above operating income', () => {
    const { diagram, figures } = flow({ net: 45 });
    const other = diagram!.nodes.find((n) => n.key === 'other')!;
    expect(other.value).toBe(15);
    expect(keys(diagram!.nodes)).not.toContain('tax');
    expect(figures).toEqual([]);
  });

  it('scales to net income when it is above revenue', () => {
    const { diagram } = flow({ net: 200 });
    expect(diagram!.nodes.find((n) => n.key === 'net')!.h).toBe(180);
    expect(diagram!.nodes.find((n) => n.key === 'revenue')!.h).toBe(90);
  });

  it('skips a missing gross profit (banks, insurers)', () => {
    expect(keys(flow({ gross: null }).diagram!.nodes)).toEqual([
      'revenue',
      'operating',
      'costs',
      'net',
      'tax',
    ]);
    expect(keys(flow({ gross: null, operating: null }).diagram!.nodes)).toEqual([
      'revenue',
      'net',
      'rest',
    ]);
  });

  it('falls back to plain figures without revenue or without any step', () => {
    expect(flow({ revenue: null }).diagram).toBeNull();
    expect(figureKeys({ revenue: null })).toEqual(['gross', 'operating', 'net']);
    expect(flow({ revenue: -3 }).diagram).toBeNull();
    const loss = flow({ gross: null, operating: null, net: -5 });
    expect(loss.diagram).toBeNull();
    expect(loss.figures.map((f) => f.key)).toEqual(['revenue', 'net']);
  });

  it('does not draw a gross profit above revenue', () => {
    const { diagram, figures } = flow({ gross: 130 });
    expect(keys(diagram!.nodes)).not.toContain('gross');
    expect(figures.map((f) => f.key)).toEqual(['gross']);
  });
});
