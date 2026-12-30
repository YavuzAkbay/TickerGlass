import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const view = {
    symbol: 'AAPL',
    interval: '1D',
    chartType: 'candles',
    setSymbol: (s: string) => {
      view.symbol = s;
    },
    setInterval: (i: string) => {
      view.interval = i;
    },
    set: () => {},
  };
  const chart = {
    getSymbol: () => view.symbol,
    getInterval: () => view.interval,
    setSymbolAndInterval: vi.fn(() => Promise.resolve()),
    timezone: 'UTC',
    store: { length: 1, time: [1_700_000_000] },
  };
  return { view, chart };
});

vi.mock('../store/chart', async (orig) => ({
  ...(await orig<typeof import('../store/chart')>()),
  runInSession: (_id: string, fn: () => unknown) => fn(),
}));
vi.mock('../store/chartView', async (orig) => ({
  ...(await orig<typeof import('../store/chartView')>()),
  // A snapshot, like zustand: the tool reads the old symbol after setting the new one.
  useChartView: { getState: () => ({ ...h.view }) },
}));
vi.mock('./context', () => ({ visibleFocus: () => null, briefFromChart: () => null }));

import { undoAiChanges } from './chat';
import { resetOnSymbolChange } from './conversations';
import { runFullTool } from './fullTools';
import { useAiChat } from './store';
import type { ToolContext } from './tools';

const ctx = () =>
  ({
    chartId: 'c1',
    chart: h.chart,
    focus: { kind: 'visible', from: 0, to: 1 },
    changes: { indicators: [], drawings: [] },
  }) as unknown as ToolContext;

beforeEach(() => {
  h.view.symbol = 'AAPL';
  useAiChat.setState({
    asking: {},
    byChart: {
      c1: {
        id: 't1',
        symbol: 'AAPL',
        contextKey: null,
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            text: 'Here is MSFT',
            content: '',
            changes: { indicators: [], drawings: [] },
          },
        ],
      },
    },
  });
});

describe('set_chart and the thread', () => {
  it('keeps the thread when the model switches the symbol, through Undo AI changes', async () => {
    const r = await runFullTool(ctx(), 'set_chart', { symbol: 'msft' });
    expect(r?.ok).toBe(true);
    expect(useAiChat.getState().byChart.c1?.symbol).toBe('MSFT');
    expect(resetOnSymbolChange('c1', 'MSFT')).toBe(false);
    undoAiChanges('c1', 'a1');
    expect(resetOnSymbolChange('c1', h.view.symbol)).toBe(false);
    expect(useAiChat.getState().byChart.c1?.messages).toHaveLength(1);
  });

  it('still starts fresh when the user switches afterwards', async () => {
    await runFullTool(ctx(), 'set_chart', { symbol: 'MSFT' });
    expect(resetOnSymbolChange('c1', 'TSLA')).toBe(true);
    expect(useAiChat.getState().byChart.c1).toBeUndefined();
  });

  it('leaves the thread alone when the load fails', async () => {
    h.chart.setSymbolAndInterval.mockRejectedValueOnce(new Error('nope'));
    const r = await runFullTool(ctx(), 'set_chart', { symbol: 'MSFT' });
    expect(r?.ok).toBe(false);
    expect(useAiChat.getState().byChart.c1?.symbol).toBe('AAPL');
  });
});
