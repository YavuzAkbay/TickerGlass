/**
 * A brief-and-follow-ups AI conversation (journal coach, earnings recap, watchlist review): the
 * messages sent and the streaming call. No tools, kept in memory only.
 */
import { streamChat, type AiChatMessage, type AiPurpose } from '../ai/api';
import { ApiError, errorMessage } from '../api/client';

/** Questions in one thread, the first one included. */
export const MAX_BRIEF_TURNS = 10;

export interface BriefTurn {
  question: string;
  answer: string;
}

/** The first question carries the brief; follow-ups are plain. Earlier answers stay in between. */
export function briefMessages(brief: string, turns: readonly BriefTurn[]): AiChatMessage[] {
  const out: AiChatMessage[] = [];
  turns.forEach((t, i) => {
    out.push({
      role: 'user',
      content: i === 0 ? `${brief}\n\nQuestion: ${t.question}` : t.question,
    });
    if (t.answer || i < turns.length - 1) out.push({ role: 'assistant', content: t.answer });
  });
  return out;
}

/**
 * Stream the answer to the last turn; `onText` gets the whole text so far. Rejects with the
 * server's message on an error event, with an AbortError when `signal` aborts.
 */
export async function askBrief(
  o: {
    purpose: AiPurpose;
    model: string;
    brief: string;
    turns: readonly BriefTurn[];
    numCtx?: number;
  },
  onText: (text: string) => void,
  signal: AbortSignal,
): Promise<void> {
  let text = '';
  let failure: string | null = null;
  await streamChat(
    {
      model: o.model,
      messages: briefMessages(o.brief, o.turns),
      purpose: o.purpose,
      ...(o.numCtx ? { numCtx: o.numCtx } : {}),
    },
    (e) => {
      if (e.t === 'delta') {
        text += e.text;
        onText(text);
      } else if (e.t === 'error') failure = e.message;
    },
    signal,
  );
  if (failure !== null) throw new Error(failure);
}

export interface BriefState {
  turns: BriefTurn[];
  busy: boolean;
  /** Raw error message of the last failed ask. */
  error: string | null;
  /** The server answered 429: another answer is running or the rate limit hit. */
  rateLimited: boolean;
  /** The brief the first answer was based on (a different text now means stale). */
  answeredBrief: string | null;
}

const IDLE: BriefState = {
  turns: [],
  busy: false,
  error: null,
  rateLimited: false,
  answeredBrief: null,
};

export interface BriefThread {
  getState: () => BriefState;
  subscribe: (fn: () => void) => () => void;
  /** `fresh` starts a new thread; otherwise `question` is a follow-up (ignored at the turn limit). */
  ask: (o: {
    model: string;
    brief: string;
    question: string;
    fresh: boolean;
    numCtx?: number;
  }) => Promise<void>;
  stop: () => void;
  /** Drop the thread and abort an answer that is still streaming. */
  reset: () => void;
}

/** An in-memory thread (not saved, not in the Ask AI history). */
export function createBriefThread(opts: { purpose: AiPurpose }): BriefThread {
  let state = IDLE;
  let ctl: AbortController | null = null;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<BriefState>) => {
    state = { ...state, ...patch };
    for (const fn of listeners) fn();
  };
  return {
    getState: () => state,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    stop: () => ctl?.abort(),
    reset: () => {
      ctl?.abort();
      ctl = null;
      state = IDLE;
      for (const fn of listeners) fn();
    },
    async ask(o) {
      if (state.busy) return;
      const question = o.question.trim();
      const prior = o.fresh ? [] : state.turns;
      if (!question || prior.length >= MAX_BRIEF_TURNS) return;
      const turns = [...prior, { question, answer: '' }];
      const last = turns.length - 1;
      // Follow-ups keep the brief the thread started with, even when they changed since.
      const brief = o.fresh ? o.brief : (state.answeredBrief ?? o.brief);
      const ac = new AbortController();
      ctl = ac;
      // A new thread replaces the old one only once its first text arrives.
      if (o.fresh) set({ busy: true, error: null, rateLimited: false });
      else set({ turns, busy: true, error: null, rateLimited: false });
      let started = false;
      try {
        await askBrief(
          {
            purpose: opts.purpose,
            model: o.model,
            brief,
            turns,
            ...(o.numCtx ? { numCtx: o.numCtx } : {}),
          },
          (answer) => {
            if (ctl !== ac) return;
            if (o.fresh && !started) {
              started = true;
              set({ turns, answeredBrief: o.brief });
            }
            set({ turns: state.turns.map((t, i) => (i === last ? { ...t, answer } : t)) });
          },
          ac.signal,
        );
      } catch (e) {
        if (ctl !== ac) return;
        const aborted = e instanceof DOMException && e.name === 'AbortError';
        // A follow-up that never got an answer is not kept as a turn.
        const kept =
          o.fresh || state.turns[last]?.answer ? state.turns : state.turns.slice(0, last);
        set({
          turns: kept,
          error: aborted ? null : errorMessage(e),
          rateLimited: e instanceof ApiError && e.status === 429,
        });
      } finally {
        if (ctl === ac) {
          ctl = null;
          set({ busy: false });
        }
      }
    },
  };
}
