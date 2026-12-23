import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiEvent } from '../ai/api';

const api = vi.hoisted(() => ({ streamChat: vi.fn() }));
vi.mock('../ai/api', () => api);

import { ApiError } from '../api/client';
import { coachMessages, createCoachThread, MAX_COACH_TURNS } from './coach';

type Body = { model: string; messages: { role: string; content: string }[]; purpose?: string };
type Script = (emit: (e: AiEvent) => void, signal: AbortSignal | undefined) => Promise<void>;
const script = (fn: Script) =>
  api.streamChat.mockImplementationOnce(
    (_b: Body, on: (e: AiEvent) => void, signal?: AbortSignal) => fn(on, signal),
  );
const delta = (text: string): AiEvent => ({ t: 'delta', text });
const abortable = (signal: AbortSignal | undefined) =>
  new Promise<void>((_, reject) =>
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
  );

const ask = (th: ReturnType<typeof createCoachThread>, question: string, fresh: boolean) =>
  th.ask({ model: 'm1', brief: 'BRIEF', question, fresh });

beforeEach(() => vi.clearAllMocks());

describe('coachMessages', () => {
  it('puts the brief in the first question only', () => {
    const m = coachMessages('BRIEF', [
      { question: 'Q1', answer: 'A1' },
      { question: 'Q2', answer: '' },
    ]);
    expect(m).toEqual([
      { role: 'user', content: 'BRIEF\n\nQuestion: Q1' },
      { role: 'assistant', content: 'A1' },
      { role: 'user', content: 'Q2' },
    ]);
  });
});

describe('coach thread', () => {
  it('streams an answer with purpose coach and no tools', async () => {
    script(async (emit) => {
      emit(delta('Hel'));
      emit(delta('lo'));
      emit({ t: 'done', reason: 'stop', promptTokens: 1, evalTokens: 1, durationMs: 1 });
    });
    const th = createCoachThread();
    await ask(th, 'What patterns?', true);
    const body = api.streamChat.mock.calls[0]![0] as Body & { tools?: unknown };
    expect(body.purpose).toBe('coach');
    expect(body.model).toBe('m1');
    expect(body.tools).toBeUndefined();
    expect(body.messages).toEqual([{ role: 'user', content: 'BRIEF\n\nQuestion: What patterns?' }]);
    expect(th.getState()).toMatchObject({
      turns: [{ question: 'What patterns?', answer: 'Hello' }],
      busy: false,
      error: null,
      answeredBrief: 'BRIEF',
    });
  });

  it('keeps the partial answer on Stop', async () => {
    script(async (emit, signal) => {
      emit(delta('part'));
      await abortable(signal);
    });
    const th = createCoachThread();
    const p = ask(th, 'Q', true);
    await Promise.resolve();
    expect(th.getState().busy).toBe(true);
    th.stop();
    await p;
    expect(th.getState()).toMatchObject({ busy: false, error: null });
    expect(th.getState().turns[0]!.answer).toBe('part');
  });

  it('drops a turn that failed before any text and reports the error', async () => {
    script(async (emit) => emit({ t: 'error', message: 'boom' }));
    const th = createCoachThread();
    await ask(th, 'Q', true);
    expect(th.getState().turns).toEqual([]);
    expect(th.getState().error).toBe('boom');
  });

  it('sends follow-ups with the earlier answer and caps the thread', async () => {
    const th = createCoachThread();
    for (let i = 0; i < MAX_COACH_TURNS; i++) {
      script(async (emit) => emit(delta(`A${i}`)));
      await ask(th, `Q${i}`, i === 0);
    }
    const second = api.streamChat.mock.calls[1]![0] as Body;
    expect(second.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(second.messages[2]!.content).toBe('Q1');
    expect(th.getState().turns).toHaveLength(MAX_COACH_TURNS);
    await ask(th, 'one too many', false);
    expect(api.streamChat).toHaveBeenCalledTimes(MAX_COACH_TURNS);
  });

  it('resets the thread and aborts a running answer', async () => {
    let aborted = false;
    script(async (emit, signal) => {
      emit(delta('x'));
      signal?.addEventListener('abort', () => (aborted = true));
      await abortable(signal);
    });
    const th = createCoachThread();
    const seen = vi.fn();
    th.subscribe(seen);
    const p = ask(th, 'Q', true);
    await Promise.resolve();
    th.reset();
    await p;
    expect(aborted).toBe(true);
    expect(th.getState()).toEqual({
      turns: [],
      busy: false,
      error: null,
      rateLimited: false,
      answeredBrief: null,
    });
    expect(seen).toHaveBeenCalled();
  });

  it('starts over with fresh: true', async () => {
    script(async (emit) => emit(delta('A')));
    script(async (emit) => emit(delta('B')));
    const th = createCoachThread();
    await ask(th, 'Q1', true);
    await ask(th, 'Q2', true);
    expect(th.getState().turns).toEqual([{ question: 'Q2', answer: 'B' }]);
  });

  it('keeps the original stats in a follow-up after the stats changed', async () => {
    script(async (emit) => emit(delta('A')));
    script(async (emit) => emit(delta('B')));
    const th = createCoachThread();
    await th.ask({ model: 'm1', brief: 'OLD', question: 'Q1', fresh: true });
    await th.ask({ model: 'm1', brief: 'NEW', question: 'Q2', fresh: false });
    const second = api.streamChat.mock.calls[1]![0] as Body;
    expect(second.messages[0]!.content).toBe('OLD\n\nQuestion: Q1');
    expect(th.getState().answeredBrief).toBe('OLD');
  });

  it('keeps the previous thread when a new one fails before any text', async () => {
    script(async (emit) => emit(delta('A')));
    script(async () => {
      throw new Error('down');
    });
    const th = createCoachThread();
    await ask(th, 'Q1', true);
    await ask(th, 'Q2', true);
    expect(th.getState().turns).toEqual([{ question: 'Q1', answer: 'A' }]);
    expect(th.getState().error).toBe('down');
  });

  it('flags a 429 so the card can show the friendly text', async () => {
    script(async () => {
      throw new ApiError('Too many', 429);
    });
    const th = createCoachThread();
    await ask(th, 'Q', true);
    expect(th.getState().rateLimited).toBe(true);
    expect(th.getState().turns).toEqual([]);
  });
});
