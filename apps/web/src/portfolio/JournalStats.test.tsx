import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JournalEntry, Portfolio, Transaction } from '../api/portfolio';

const api = vi.hoisted(() => ({ streamChat: vi.fn(), getAiStatus: vi.fn() }));
vi.mock('../ai/api', async (orig) => ({ ...(await orig<object>()), ...api }));

import type { AiStatus } from '../ai/api';
import { useAiStatus } from '../ai/store';
import { JournalStats } from './JournalStats';

const L = (day: number) => new Date(2024, 0, day, 12).toISOString();
const pf = { id: 'p1', name: 'Main', baseCurrency: 'USD', costMethod: 'fifo' } as Portfolio;
const row = (id: string, kind: 'buy' | 'sell', day: number, price: number): Transaction =>
  ({
    id,
    portfolioId: 'p1',
    kind,
    time: L(day),
    symbol: 'AAA',
    quantity: 10,
    price,
    amount: null,
    fee: 0,
    currency: 'USD',
  }) as Transaction;
const txs = [
  row('b1', 'buy', 1, 100),
  row('s1', 'sell', 3, 110),
  row('b2', 'buy', 4, 100),
  row('s2', 'sell', 5, 95),
];
const entry = (transactionId: string | null, setup: string): JournalEntry =>
  ({
    id: `e-${setup}`,
    portfolioId: 'p1',
    transactionId,
    symbol: 'AAA',
    noteId: null,
    setup,
    tags: [],
    stop: 95,
    rMultiple: null,
    hasScreenshot: false,
    status: null,
    side: null,
    entry: null,
    target: null,
    quantity: null,
    revision: 1,
    createdAt: L(1),
    updatedAt: L(1),
  }) as JournalEntry;

const render = (journal: JournalEntry[], transactions = txs) =>
  renderToStaticMarkup(
    <JournalStats portfolio={pf} transactions={transactions} journal={journal} />,
  );

/** SSR reads a store's initial state, so the status is written there. */
const setStatus = (status: AiStatus) => {
  Object.assign(useAiStatus.getInitialState(), { status });
  useAiStatus.setState({ status });
};

beforeEach(() => {
  setStatus({ enabled: false });
});

describe('JournalStats', () => {
  it('shows the empty state without closed trades', () => {
    const html = render([], []);
    expect(html).toContain('No closed trades to score');
    expect(html).not.toContain('data-testid="coach');
  });

  it('shows cards, tables and discipline for the journaled scope', () => {
    const html = render([entry('b1', 'Breakout'), entry('b2', 'Pullback')]);
    expect(html).toContain('data-testid="journal-overall"');
    expect(html).toContain('Breakout');
    expect(html).toContain('Pullback');
    expect(html).toContain('50%');
    expect(html).toContain('few trades');
    expect(html).toContain('data-testid="journal-discipline"');
  });

  it('scores only linked trades while scope is journaled', () => {
    const html = render([entry('b1', 'Breakout')]);
    expect(html).toContain('Breakout');
    expect(html).not.toContain('(no journal)');
  });

  it('shows the AI off note instead of the coach', () => {
    const html = render([entry('b1', 'Breakout')]);
    expect(html).toContain('data-testid="coach-off"');
    expect(html).toContain('AI is off');
  });

  it('names the model and warns about the cloud connection', () => {
    setStatus({
      enabled: true,
      provider: 'ollama',
      reachable: true,
      error: null,
      defaultModel: 'gpt-x',
      numCtx: 8192,
      maxImageBytes: 1,
      models: [
        {
          name: 'gpt-x',
          vision: false,
          tools: true,
          parameterSize: null,
          sizeBytes: null,
          tier: 'full',
          cloud: true,
          connection: 'My Cloud',
        },
      ],
    });
    const html = render([entry('b1', 'Breakout')]);
    expect(html).toContain('Model: gpt-x');
    expect(html).toContain('Your journal stats are sent to My Cloud.');
    expect(html).toContain('Coach me');
  });
});
