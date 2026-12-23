import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  putConversation: vi.fn(),
  getConversation: vi.fn(),
  listConversations: vi.fn(),
  patchConversation: vi.fn(),
  deleteConversation: vi.fn(),
  deleteConversationsBySymbol: vi.fn(),
}));
vi.mock('./conversationsApi', () => api);
const exec = vi.hoisted(() => vi.fn());
vi.mock('../store/chart', async (orig) => ({
  ...(await orig<typeof import('../store/chart')>()),
  setActiveChart: vi.fn(),
}));
vi.mock('../commands/registry', () => ({ commands: { execute: exec } }));

import { ApiError } from '../api/client';
import { useChartStore } from '../store/chart';
import {
  deriveTitle,
  forgetSaved,
  saveNow,
  hydrateMessages,
  invalidateSaved,
  newChat,
  removeConversation,
  removeSymbolConversations,
  renameConversation,
  switchPending,
  openConversation,
  resetOnSymbolChange,
  savedFor,
  scheduleSave,
  slimMessages,
} from './conversations';
import {
  DEFAULT_AI_PREFS,
  EMPTY_CONVERSATION,
  useAiChat,
  useAiPrefs,
  parseAiPrefs,
  type UiMessage,
} from './store';

const ctx = { label: 'Visible', text: 'BRIEF', tokens: 5, trimmed: ['x'], images: 1 };
const msgs = (): UiMessage[] => [
  {
    id: 'u1',
    role: 'user',
    text: '  What happened?  ',
    content: 'BRIEF\n\nQuestion: What happened?',
    context: ctx,
    images: ['AAAA'],
  },
  {
    id: 'a1',
    role: 'assistant',
    text: 'Rallied',
    content: '',
    status: 'streaming',
    thinking: 't'.repeat(25_000),
    model: 'm1',
    toolCalls: [{ name: 'add_indicator', arguments: { id: 'rsi' } }],
    changes: { indicators: ['i'], drawings: [] },
    changesUndone: true,
  },
  {
    id: 't1',
    role: 'tool',
    text: 'Added RSI',
    content: '{}',
    toolName: 'add_indicator',
    ok: true,
    screenerSpec: {} as never,
    alertForm: {} as never,
  },
];

function seed(chartId = 'c1', symbol = 'AAPL') {
  useAiChat.setState({
    byChart: { [chartId]: { id: 'th1', symbol, messages: msgs(), contextKey: 'k' } },
    asking: {},
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.values(api).forEach((f) => f.mockReset());
  api.putConversation.mockResolvedValue({ id: 'th1', symbol: 'AAPL' });
  exec.mockReset();
  useAiPrefs.setState({ ...DEFAULT_AI_PREFS });
  useAiChat.setState({ byChart: {}, asking: {}, selection: {} });
  invalidateSaved();
  forgetSaved();
});
afterEach(() => vi.useRealTimers());

describe('slimMessages', () => {
  it('drops pictures, undo data and payloads; keeps the brief in content', () => {
    const [u, a, t] = slimMessages(msgs());
    expect(u).toEqual({
      id: 'u1',
      role: 'user',
      text: '  What happened?  ',
      content: 'BRIEF\n\nQuestion: What happened?',
      context: { label: 'Visible', tokens: 5, trimmed: ['x'], images: 1 },
    });
    expect(u).not.toHaveProperty('images');
    expect(a).not.toHaveProperty('changes');
    expect(a).not.toHaveProperty('changesUndone');
    expect(a!.thinking).toHaveLength(20_000);
    expect(a!.status).toBe('stopped'); // was streaming
    expect(a!.toolCalls).toEqual([{ name: 'add_indicator', arguments: { id: 'rsi' } }]);
    expect(t).not.toHaveProperty('screenerSpec');
    expect(t).not.toHaveProperty('alertForm');
    expect(t).toMatchObject({ toolName: 'add_indicator', ok: true });
    expect(JSON.stringify([u, a, t])).not.toContain('AAAA');
  });

  it('keeps the last 400 messages', () => {
    const many = Array.from({ length: 450 }, (_, i) => ({
      id: `m${i}`,
      role: 'user' as const,
      text: 'q',
      content: 'q',
    }));
    const out = slimMessages(many);
    expect(out).toHaveLength(400);
    expect(out[0]!.id).toBe('m50');
  });

  it('round-trips through hydrate without undo data', () => {
    const back = hydrateMessages(slimMessages(msgs()));
    expect(back[0]!.context).toEqual({ ...ctx, text: '', trimmed: ['x'] });
    expect(back[1]).not.toHaveProperty('changes');
    expect(back[2]!.text).toBe('Added RSI');
  });
});

describe('deriveTitle', () => {
  it('uses the first question, trimmed to 80 characters', () => {
    expect(deriveTitle(msgs())).toBe('What happened?');
    const long = [{ id: 'u', role: 'user' as const, text: 'x'.repeat(200), content: '' }];
    expect(deriveTitle(long)).toHaveLength(80);
    expect(deriveTitle([])).toBe('Chat');
  });
});

describe('autosave', () => {
  it('saves once, 1 s after the last settle', async () => {
    seed();
    scheduleSave('c1');
    await vi.advanceTimersByTimeAsync(600);
    scheduleSave('c1'); // restarts the wait
    await vi.advanceTimersByTimeAsync(600);
    expect(api.putConversation).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(api.putConversation).toHaveBeenCalledTimes(1);
    const [id, body] = api.putConversation.mock.calls[0]!;
    expect(id).toBe('th1');
    expect(body).toMatchObject({ symbol: 'AAPL', title: 'What happened?', model: 'm1' });
    expect(body.messages[1].status).toBe('stopped');
    expect(useAiChat.getState().byChart['c1']!.savedAt).toBeTypeOf('number');
  });

  it('does nothing when the preference is off', async () => {
    useAiPrefs.setState({ saveConversations: false });
    seed();
    scheduleSave('c1');
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.putConversation).not.toHaveBeenCalled();
  });

  it('stays quiet on failure and saves again on the next settle', async () => {
    seed();
    api.putConversation.mockRejectedValueOnce(new Error('offline'));
    scheduleSave('c1');
    await vi.advanceTimersByTimeAsync(1100);
    expect(useAiChat.getState().byChart['c1']!.savedAt).toBeUndefined();
    scheduleSave('c1');
    await vi.advanceTimersByTimeAsync(1100);
    expect(api.putConversation).toHaveBeenCalledTimes(2);
    expect(useAiChat.getState().byChart['c1']!.savedAt).toBeTypeOf('number');
  });

  it('uses a renamed title', async () => {
    seed();
    useAiChat.getState().update('c1', (c) => ({ ...c, title: 'Mine' }));
    scheduleSave('c1');
    await vi.advanceTimersByTimeAsync(1100);
    expect(api.putConversation.mock.calls[0]![1].title).toBe('Mine');
  });
});

describe('symbol change', () => {
  it('saves the old thread and starts a fresh one for the new symbol', async () => {
    seed('c1', 'AAPL');
    expect(resetOnSymbolChange('c1', 'MSFT')).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.putConversation).toHaveBeenCalledTimes(1);
    expect(useAiChat.getState().byChart['c1']).toBeUndefined();
  });

  it('keeps the thread for the same symbol, an empty one, or a running answer', () => {
    seed('c1', 'AAPL');
    expect(resetOnSymbolChange('c1', 'aapl')).toBe(false);
    useAiChat.setState({ asking: { c1: true } });
    expect(resetOnSymbolChange('c1', 'MSFT')).toBe(false);
    useAiChat.setState({ byChart: {}, asking: {} });
    expect(resetOnSymbolChange('c1', 'MSFT')).toBe(false);
  });

  it('looks up the resume candidate once per symbol per minute', async () => {
    api.listConversations.mockResolvedValue({ items: [{ id: 'x', updatedAt: 'now' }] });
    expect((await savedFor('msft', 0))[0]!.id).toBe('x');
    await savedFor('MSFT', 30_000);
    expect(api.listConversations).toHaveBeenCalledTimes(1);
    expect(api.listConversations).toHaveBeenCalledWith({ symbol: 'MSFT', limit: 50 });
    await savedFor('MSFT', 61_000);
    expect(api.listConversations).toHaveBeenCalledTimes(2);
  });
});

describe('opening a thread', () => {
  const full = {
    id: 'old',
    symbol: 'TSLA',
    title: 'Earlier',
    messages: slimMessages(msgs()),
  };

  it('loads messages, resets contextKey and switches the chart symbol', async () => {
    api.getConversation.mockResolvedValue(full);
    seed('c1', 'AAPL');
    useChartStore.setState({ symbolInfo: { symbol: 'AAPL' } as never });
    await openConversation('c1', 'old');
    const c = useAiChat.getState().byChart['c1']!;
    expect(c).toMatchObject({ id: 'old', symbol: 'TSLA', title: 'Earlier', contextKey: null });
    expect(c.messages).toHaveLength(3);
    expect(c.messages.every((m) => !m.changes)).toBe(true);
    // The thread that was open got saved first.
    expect(api.putConversation.mock.calls[0]![0]).toBe('th1');
    expect(exec).toHaveBeenCalledWith('chart.setSymbol', 'TSLA');
  });

  it('does not switch when the chart already shows the symbol', async () => {
    api.getConversation.mockResolvedValue(full);
    useChartStore.setState({ symbolInfo: { symbol: 'tsla' } as never });
    await openConversation('c1', 'old');
    expect(exec).not.toHaveBeenCalled();
  });

  it('new chat saves then clears', async () => {
    seed();
    newChat('c1');
    await vi.advanceTimersByTimeAsync(0);
    expect(api.putConversation).toHaveBeenCalledTimes(1);
    expect(useAiChat.getState().byChart['c1']).toBeUndefined();
    expect(useAiChat.getState().byChart['c1'] ?? EMPTY_CONVERSATION).toBe(EMPTY_CONVERSATION);
  });
});

describe('saveConversations preference', () => {
  it('defaults on and parses old stored prefs without it', () => {
    expect(DEFAULT_AI_PREFS.saveConversations).toBe(true);
    expect(parseAiPrefs({ model: 'm', allowActions: false })).toEqual({
      model: 'm',
      allowActions: false,
    });
    expect(parseAiPrefs({ saveConversations: false })).toEqual({ saveConversations: false });
    expect(parseAiPrefs({ saveConversations: 'no' })).toEqual({});
  });
});

const apiErr = (status: number) => new ApiError('x', status);

describe('opening a thread, races', () => {
  const full = { id: 'old', symbol: 'TSLA', title: 'Earlier', messages: slimMessages(msgs()) };

  it('does nothing when that thread is already open', async () => {
    seed('c1', 'AAPL');
    await openConversation('c1', 'th1');
    expect(api.getConversation).not.toHaveBeenCalled();
  });

  it('aborts the swap when a question started while it loaded', async () => {
    seed('c1', 'AAPL');
    api.getConversation.mockImplementation(async () => {
      useAiChat.setState({ asking: { c1: true } });
      return full;
    });
    await expect(openConversation('c1', 'old')).rejects.toThrow();
    expect(useAiChat.getState().byChart['c1']!.id).toBe('th1');
  });

  it('aborts when the thread changed while it loaded', async () => {
    seed('c1', 'AAPL');
    api.getConversation.mockImplementation(async () => {
      useAiChat.getState().update('c1', (c) => ({ ...c, messages: [...c.messages, msgs()[0]!] }));
      return full;
    });
    await expect(openConversation('c1', 'old')).rejects.toThrow();
  });

  it('keeps the opened thread while the chart still shows the old symbol', async () => {
    api.getConversation.mockResolvedValue(full);
    seed('c1', 'AAPL');
    useChartStore.setState({ symbolInfo: { symbol: 'AAPL' } as never });
    await openConversation('c1', 'old');
    expect(switchPending('c1', 'AAPL')).toBe('TSLA');
    expect(resetOnSymbolChange('c1', 'AAPL')).toBe(false);
    expect(useAiChat.getState().byChart['c1']!.id).toBe('old');
    // Once the chart shows it, the marker is gone and a later change resets.
    expect(resetOnSymbolChange('c1', 'TSLA')).toBe(false);
    expect(switchPending('c1', 'TSLA')).toBeNull();
    expect(resetOnSymbolChange('c1', 'MSFT')).toBe(true);
  });
});

describe('unchanged threads', () => {
  it('does not save a thread again when nothing changed', async () => {
    seed();
    await saveNow('c1');
    expect(api.putConversation).toHaveBeenCalledTimes(1);
    await saveNow('c1');
    newChat('c1');
    expect(api.putConversation).toHaveBeenCalledTimes(1);
  });

  it('does not save an opened thread that was not touched', async () => {
    api.getConversation.mockResolvedValue({
      id: 'old',
      symbol: 'AAPL',
      title: 'Earlier',
      messages: slimMessages(msgs()),
    });
    useChartStore.setState({ symbolInfo: { symbol: 'AAPL' } as never });
    await openConversation('c1', 'old');
    newChat('c1');
    await vi.advanceTimersByTimeAsync(0);
    expect(api.putConversation).not.toHaveBeenCalled();
  });
});

describe('deleting', () => {
  it('a thread deleted mid-answer is not saved again when the answer settles', async () => {
    seed();
    useAiChat.setState({ asking: { c1: true } });
    scheduleSave('c1');
    api.deleteConversation.mockResolvedValue(undefined);
    await removeConversation('c1', 'th1');
    const c = useAiChat.getState().byChart['c1']!;
    expect(c.id).toBeUndefined();
    scheduleSave('c1');
    await vi.advanceTimersByTimeAsync(2000);
    expect(api.putConversation).not.toHaveBeenCalled();
  });

  it('delete all for a symbol detaches the open thread of that symbol (any case)', async () => {
    seed('c1', 'AAPL');
    api.deleteConversationsBySymbol.mockResolvedValue(undefined);
    await removeSymbolConversations('c1', 'aapl');
    expect(api.deleteConversationsBySymbol).toHaveBeenCalledWith('aapl');
    expect(useAiChat.getState().byChart['c1']).toBeUndefined();
  });
});

describe('too big', () => {
  it('retries once with the newer half, then gives up quietly', async () => {
    seed();
    api.putConversation.mockRejectedValueOnce(apiErr(413));
    await saveNow('c1');
    expect(api.putConversation).toHaveBeenCalledTimes(2);
    expect(api.putConversation.mock.calls[1]![1].messages).toHaveLength(1);

    api.putConversation.mockReset();
    api.putConversation.mockRejectedValue(apiErr(413));
    useAiChat.getState().update('c1', (c) => ({ ...c, messages: [...c.messages, msgs()[2]!] }));
    await expect(saveNow('c1')).resolves.toBeUndefined();
    expect(api.putConversation).toHaveBeenCalledTimes(2);
  });
});

describe('rename and queued saves', () => {
  it('runs the rename after a save in flight and the save carries the new title', async () => {
    seed();
    const order: string[] = [];
    api.putConversation.mockImplementation(async (_id: string, b: { title: string }) => {
      order.push(`put:${b.title}`);
    });
    api.patchConversation.mockImplementation(async () => {
      order.push('patch');
      return { id: 'th1', symbol: 'AAPL', title: 'Mine' };
    });
    const save = saveNow('c1');
    const ren = renameConversation('c1', 'th1', 'Mine');
    await Promise.all([save, ren]);
    expect(order).toEqual(['put:Mine', 'patch']);
    expect(useAiChat.getState().byChart['c1']!.title).toBe('Mine');
  });
});
