import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiEvent } from './api';

const api = vi.hoisted(() => ({ streamChat: vi.fn() }));
vi.mock('./api', () => api);

import { createBriefThread, MAX_BRIEF_TURNS } from './briefThread';

beforeEach(() => vi.clearAllMocks());

describe('createBriefThread', () => {
  it('sends the purpose it was created with and the brief with the first question only', async () => {
    api.streamChat.mockImplementation(async (_b: unknown, on: (e: AiEvent) => void) => {
      on({ t: 'delta', text: 'ok' });
    });
    const th = createBriefThread({ purpose: 'earnings' });
    await th.ask({ model: 'm', brief: 'BRIEF', question: 'Q1', fresh: true });
    await th.ask({ model: 'm', brief: 'CHANGED', question: 'Q2', fresh: false });
    const [first, second] = api.streamChat.mock.calls.map((c) => c[0]);
    expect(first.purpose).toBe('earnings');
    expect(first.messages[0].content).toBe('BRIEF\n\nQuestion: Q1');
    expect(second.purpose).toBe('earnings');
    expect(second.messages[0].content).toContain('BRIEF');
    expect(second.messages[0].content).not.toContain('CHANGED');
    expect(second.messages[2]).toEqual({ role: 'user', content: 'Q2' });
    expect(th.getState()).toMatchObject({ answeredBrief: 'BRIEF', busy: false });
  });

  it('stops at the turn limit', async () => {
    api.streamChat.mockImplementation(async (_b: unknown, on: (e: AiEvent) => void) => {
      on({ t: 'delta', text: 'a' });
    });
    const th = createBriefThread({ purpose: 'watchlist' });
    await th.ask({ model: 'm', brief: 'B', question: 'q', fresh: true });
    for (let i = 1; i < MAX_BRIEF_TURNS + 2; i++)
      await th.ask({ model: 'm', brief: 'B', question: 'q', fresh: false });
    expect(th.getState().turns).toHaveLength(MAX_BRIEF_TURNS);
  });
});
