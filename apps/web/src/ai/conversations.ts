/**
 * Saved Ask AI threads (docs/design/roadmap-v4.md, D6a): the slim copy that goes to the server,
 * debounced autosave, the per-symbol "resume" lookup, and opening a saved thread. Saving is quiet:
 * a failure never reaches the chat and the next settled answer retries.
 */
import { ApiError } from '../api/client';
import { commands } from '../commands/registry';
import { relativeTime } from '../sidebar/format';
import { setActiveChart, useChartStore } from '../store/chart';
import {
  deleteConversation,
  deleteConversationsBySymbol,
  getConversation,
  listConversations,
  patchConversation,
  putConversation,
  type ConversationSummary,
  type SavedMessage,
} from './conversationsApi';
import {
  EMPTY_CONVERSATION,
  useAiChat,
  useAiPrefs,
  type Conversation,
  type UiMessage,
} from './store';

export const SAVE_DEBOUNCE_MS = 1000;
export const LIST_TTL_MS = 60_000;
export const MAX_TITLE = 80;
export const MAX_THINKING = 20_000;
export const MAX_MESSAGES = 400;

/** The slim copy of a message: never pictures, undo data, or the screener / alert payloads. */
export function slimMessage(m: UiMessage): SavedMessage {
  const out: SavedMessage = { id: m.id, role: m.role, text: m.text, content: m.content };
  if (m.context)
    out.context = {
      label: m.context.label,
      tokens: m.context.tokens,
      trimmed: [...m.context.trimmed],
      images: m.context.images,
    };
  if (m.thinking) out.thinking = m.thinking.slice(0, MAX_THINKING);
  // A message still streaming when saved will never finish after a reload.
  if (m.status) out.status = m.status === 'streaming' ? 'stopped' : m.status;
  if (m.error !== undefined) out.error = m.error;
  if (m.model !== undefined) out.model = m.model;
  if (m.stats) out.stats = { ...m.stats };
  if (m.toolCalls) out.toolCalls = m.toolCalls.map((c) => ({ ...c }));
  if (m.toolName !== undefined) out.toolName = m.toolName;
  if (m.ok !== undefined) out.ok = m.ok;
  return out;
}

export function slimMessages(messages: readonly UiMessage[]): SavedMessage[] {
  return messages.slice(-MAX_MESSAGES).map(slimMessage);
}

/** Saved copy back to what the panel shows (no pictures, no undo; the brief stays in `content`). */
export function hydrateMessages(stored: readonly SavedMessage[]): UiMessage[] {
  const out: UiMessage[] = [];
  for (const s of stored) {
    if (!s || typeof s.id !== 'string' || !['user', 'assistant', 'tool'].includes(s.role)) continue;
    const { context, ...rest } = s;
    out.push({
      ...rest,
      text: typeof s.text === 'string' ? s.text : '',
      content: typeof s.content === 'string' ? s.content : '',
      ...(context ? { context: { ...context, text: '' } } : {}),
    });
  }
  return out;
}

/** First question, trimmed to 80 characters. */
export function deriveTitle(messages: readonly UiMessage[]): string {
  const first =
    messages
      .find((m) => m.role === 'user')
      ?.text.trim()
      .replace(/\s+/g, ' ') ?? '';
  return first.slice(0, MAX_TITLE).trim() || 'Chat';
}

/** "2h ago" for a server timestamp. */
export const relativeUpdated = (iso: string): string =>
  relativeTime(Date.parse(iso) / 1000, Date.now());

const newId = (): string => crypto.randomUUID();

// ------------------------------------------------------------ list cache

const lists = new Map<string, { at: number; items: ConversationSummary[] }>();

/** Saved threads of a symbol, newest first; one call per symbol per minute. */
export async function savedFor(symbol: string, now = Date.now()): Promise<ConversationSummary[]> {
  const key = symbol.toUpperCase();
  const hit = lists.get(key);
  if (hit && now - hit.at < LIST_TTL_MS) return hit.items;
  const { items } = await listConversations({ symbol: key, limit: 50 });
  lists.set(key, { at: now, items });
  return items;
}

export function invalidateSaved(symbol?: string): void {
  if (symbol) lists.delete(symbol.toUpperCase());
  else lists.clear();
}

// ------------------------------------------------------------ autosave

/** Chart switches started by `openConversation`: symbol wanted, until the chart shows it. */
const switching = new Map<string, { symbol: string; at: number }>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const chains = new Map<string, Promise<unknown>>();
/** What the server holds per thread id (see `fingerprint`): an unchanged thread is not sent again. */
const saved = new Map<string, string>();
/** Titles renamed while a write for the thread may still be queued. */
const renamed = new Map<string, string>();

const savingOn = (): boolean => useAiPrefs.getState().saveConversations;

function writeBody(conv: Conversation) {
  const model = [...conv.messages].reverse().find((m) => m.role === 'assistant' && m.model)?.model;
  return {
    symbol: conv.symbol!,
    title: conv.title?.trim() || deriveTitle(conv.messages),
    ...(model ? { model } : {}),
    messages: slimMessages(conv.messages),
  };
}

/** Forget what was saved (tests, sign-out). */
export function forgetSaved(): void {
  saved.clear();
  renamed.clear();
  switching.clear();
}

/** Cheap change detector: count, last message, its state and size, title, symbol. */
export function fingerprint(conv: Conversation): string {
  const last = conv.messages.at(-1);
  return [
    conv.messages.length,
    last?.id ?? '',
    last?.status ?? '',
    last?.text.length ?? 0,
    conv.title?.trim() || deriveTitle(conv.messages),
    conv.symbol ?? '',
  ].join('|');
}

/** Run `fn` after the earlier writes of this thread; later ones wait for it, even when it fails. */
function enqueue<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const run = (chains.get(id) ?? Promise.resolve()).then(fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  chains.set(id, tail);
  void tail.then(() => {
    if (chains.get(id) === tail) {
      chains.delete(id);
      renamed.delete(id);
    }
  });
  return run;
}

const tooBig = (e: unknown): boolean => e instanceof ApiError && e.status === 413;

/** Save the chart's thread now. Resolves when the request finished (never rejects). */
export function saveNow(chartId: string): Promise<void> {
  const t = timers.get(chartId);
  if (t !== undefined) {
    clearTimeout(t);
    timers.delete(chartId);
  }
  const conv = useAiChat.getState().byChart[chartId];
  if (!savingOn() || !conv?.id || !conv.symbol) return Promise.resolve();
  if (!conv.messages.some((m) => m.role === 'assistant')) return Promise.resolve();
  const { id, symbol } = conv;
  const fp = fingerprint(conv);
  if (saved.get(id) === fp) return Promise.resolve();
  const body = writeBody(conv);
  const put = async (messages: SavedMessage[]) => {
    const renamedTo = renamed.get(id);
    await putConversation(id, { ...body, ...(renamedTo ? { title: renamedTo } : {}), messages });
  };
  return enqueue(id, async () => {
    try {
      try {
        await put(body.messages);
      } catch (e) {
        if (!tooBig(e)) throw e;
        // Too big: keep the newer half and try once more.
        await put(body.messages.slice(Math.ceil(body.messages.length / 2)));
      }
      saved.set(id, fp);
      invalidateSaved(symbol);
      const cur = useAiChat.getState().byChart[chartId];
      if (cur?.id === id)
        useAiChat.getState().update(chartId, (c) => ({ ...c, savedAt: Date.now() }));
    } catch {
      // Quiet: the next settled answer saves again.
    }
  });
}

/** Save 1 s after the last call; each call restarts the wait. No-op while saving is off. */
export function scheduleSave(chartId: string): void {
  const prev = timers.get(chartId);
  if (prev !== undefined) clearTimeout(prev);
  if (!savingOn()) {
    timers.delete(chartId);
    return;
  }
  timers.set(
    chartId,
    setTimeout(() => {
      timers.delete(chartId);
      void saveNow(chartId);
    }, SAVE_DEBOUNCE_MS),
  );
}

// ------------------------------------------------------------ threads

/** Give the chart's thread an id and symbol when its first message goes in. */
export function ensureThread(chartId: string, symbol: string): void {
  useAiChat
    .getState()
    .update(chartId, (c) => (c.id && c.symbol ? c : { ...c, id: c.id ?? newId(), symbol }));
}

/**
 * The model's `set_chart` moved the chart: its thread goes along, so it is not taken for a switch
 * away from it. A symbol the user picks never comes through here.
 */
export function followChartSwitch(chartId: string, symbol: string): void {
  const { byChart, update } = useAiChat.getState();
  const from = byChart[chartId]?.symbol;
  if (!from || from === symbol) return;
  update(chartId, (c) => ({ ...c, symbol }));
  invalidateSaved(from);
}

/** A fresh, empty thread (the old one is saved in the background). */
export function newChat(chartId: string): void {
  void saveNow(chartId);
  useAiChat.getState().clear(chartId);
}

const SWITCH_WAIT_MS = 20_000;

/** The chart is still moving to the symbol of a thread that was just opened. */
export function switchPending(
  chartId: string,
  chartSymbol: string,
  now = Date.now(),
): string | null {
  const w = switching.get(chartId);
  if (!w) return null;
  if (w.symbol.toUpperCase() === chartSymbol.toUpperCase() || now - w.at > SWITCH_WAIT_MS) {
    switching.delete(chartId);
    return null;
  }
  return w.symbol;
}

/**
 * The chart moved to another symbol while its thread is about the old one: save it and start a
 * fresh thread. Returns true when it did.
 */
export function resetOnSymbolChange(chartId: string, symbol: string): boolean {
  const conv = useAiChat.getState().byChart[chartId];
  if (!conv?.messages.length || !conv.symbol || conv.symbol.toUpperCase() === symbol.toUpperCase())
    return false;
  if (useAiChat.getState().asking[chartId]) return false;
  // The chart is on its way to this thread's symbol: not a change away from it.
  if (switchPending(chartId, symbol)) return false;
  void saveNow(chartId);
  useAiChat.getState().clear(chartId);
  return true;
}

/** Load a saved thread into the chart; its symbol becomes the chart's. Throws on a failed load. */
export async function openConversation(chartId: string, id: string): Promise<void> {
  const before = useAiChat.getState().byChart[chartId];
  if (before?.id === id) return;
  // Whatever is open is saved before it is replaced (the body is taken now).
  void saveNow(chartId);
  const full = await getConversation(id);
  const now = useAiChat.getState();
  if (now.asking[chartId] || now.byChart[chartId]?.messages !== before?.messages)
    throw new Error('The chat changed while it loaded. Open it again.');
  const messages = hydrateMessages(full.messages);
  const conv: Conversation = {
    ...EMPTY_CONVERSATION,
    id: full.id,
    symbol: full.symbol,
    title: full.title,
    savedAt: Date.now(),
    messages,
    // The next question sends a fresh brief and picture.
    contextKey: null,
  };
  saved.set(full.id, fingerprint(conv));
  now.update(chartId, () => conv);
  const current = useChartStore.getState().symbolInfo?.symbol;
  if (!current || current.toUpperCase() !== full.symbol.toUpperCase()) {
    switching.set(chartId, { symbol: full.symbol, at: Date.now() });
    // The command acts on the active chart.
    if (useChartStore.getState().activeId !== chartId) setActiveChart(chartId);
    commands.execute('chart.setSymbol', full.symbol);
  }
}

/** The open thread was deleted: stop it from being saved again (a new question starts a new one). */
function forgetOpen(chartId: string | null, match: (c: Conversation) => boolean): void {
  if (!chartId) return;
  const s = useAiChat.getState();
  const conv = s.byChart[chartId];
  if (!conv || !match(conv)) return;
  const t = timers.get(chartId);
  if (t !== undefined) {
    clearTimeout(t);
    timers.delete(chartId);
  }
  if (conv.id) saved.delete(conv.id);
  if (s.asking[chartId])
    s.update(chartId, ({ id: _id, savedAt: _at, title: _title, ...rest }) => rest);
  else s.clear(chartId);
}

/** Delete a saved thread; the open one is cleared when it was it, or detached mid-answer. */
export async function removeConversation(chartId: string | null, id: string): Promise<void> {
  forgetOpen(chartId, (c) => c.id === id);
  renamed.delete(id);
  await enqueue(id, () => deleteConversation(id));
  saved.delete(id);
  invalidateSaved();
}

/** Delete every saved thread of a symbol (the open one too, when it is about it). */
export async function removeSymbolConversations(
  chartId: string | null,
  symbol: string,
): Promise<void> {
  forgetOpen(chartId, (c) => c.symbol?.toUpperCase() === symbol.toUpperCase());
  await deleteConversationsBySymbol(symbol);
  saved.clear();
  invalidateSaved();
}

/** Rename a saved thread; the open one follows. Waits for this thread's queued saves. */
export async function renameConversation(
  chartId: string | null,
  id: string,
  title: string,
): Promise<void> {
  renamed.set(id, title);
  try {
    const result = await enqueue(id, () => patchConversation(id, { title }));
    invalidateSaved(result.symbol);
    const s = useAiChat.getState();
    if (chartId && s.byChart[chartId]?.id === id) {
      s.update(chartId, (c) => ({ ...c, title: result.title }));
      const cur = useAiChat.getState().byChart[chartId];
      if (cur && saved.has(id)) saved.set(id, fingerprint(cur));
    }
  } catch (e) {
    if (renamed.get(id) === title) renamed.delete(id);
    throw e;
  }
}
