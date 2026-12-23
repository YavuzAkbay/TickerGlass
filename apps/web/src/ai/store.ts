/**
 * Ask AI state: synced preferences (setting `ai.prefs`), the server status, and one active
 * conversation per chart (saved per symbol by `conversations.ts` unless the user turned it off).
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isObj } from '../persist/net';
import { getAiStatus, type AiStatus } from './api';
import type { FormState } from '../alerts/dialog/form';
import type { ScreenSpec } from '../screener/server/types';
import type { AiChanges, ToolCall } from './tools';

// ------------------------------------------------------------ preferences

export interface AiPrefs {
  /** Chosen model; '' = the server default. */
  model: string;
  /** Attach a picture of the chart when the model can read images. */
  includeImage: boolean;
  /** Let a model with tool support add indicators and draw on the chart. */
  allowActions: boolean;
  /** Context window in tokens for this user's questions; 0 = the server's default. */
  numCtx: number;
  /** Keep Ask AI threads on the server (per symbol) so they survive a reload. */
  saveConversations: boolean;
}

/** Context windows offered in the panel (the server accepts 2K–128K). */
export const CONTEXT_WINDOWS = [8192, 16384, 32768, 65536, 131072] as const;

export const DEFAULT_AI_PREFS: AiPrefs = {
  model: '',
  includeImage: true,
  allowActions: true,
  numCtx: 0,
  saveConversations: true,
};

export function parseAiPrefs(v: unknown): Partial<AiPrefs> {
  const out: Partial<AiPrefs> = {};
  if (!isObj(v)) return out;
  if (typeof v.model === 'string' && v.model.length <= 200) out.model = v.model;
  if (typeof v.includeImage === 'boolean') out.includeImage = v.includeImage;
  if (typeof v.allowActions === 'boolean') out.allowActions = v.allowActions;
  if (typeof v.saveConversations === 'boolean') out.saveConversations = v.saveConversations;
  if (
    typeof v.numCtx === 'number' &&
    Number.isInteger(v.numCtx) &&
    (v.numCtx === 0 || (v.numCtx >= 2048 && v.numCtx <= 131072))
  )
    out.numCtx = v.numCtx;
  return out;
}

interface PrefsState extends AiPrefs {
  set: (patch: Partial<AiPrefs>) => void;
}

const pickPrefs = (s: AiPrefs): AiPrefs => ({
  model: s.model,
  includeImage: s.includeImage,
  allowActions: s.allowActions,
  numCtx: s.numCtx,
  saveConversations: s.saveConversations,
});

export const useAiPrefs = create<PrefsState>()(
  persist<PrefsState, [], [], AiPrefs>(
    (set) => ({
      ...DEFAULT_AI_PREFS,
      set: (patch) => set(parseAiPrefs({ ...patch })),
    }),
    {
      name: 'tickerglass-ai-prefs',
      version: 1,
      partialize: pickPrefs,
      merge: (persisted, current) => ({ ...current, ...parseAiPrefs(persisted) }),
    },
  ),
);

export const readAiPrefs = (): AiPrefs => pickPrefs(useAiPrefs.getState());

// ------------------------------------------------------------ server status

interface StatusState {
  status: AiStatus | null;
  loading: boolean;
  /** The status request itself failed (API down, signed out). */
  error: string | null;
  refresh: () => Promise<void>;
}

let statusRequest: Promise<void> | null = null;

export const useAiStatus = create<StatusState>()((set) => ({
  status: null,
  loading: false,
  error: null,
  refresh: () => {
    statusRequest ??= (async () => {
      set({ loading: true });
      try {
        set({ status: await getAiStatus(), error: null });
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e) });
      } finally {
        set({ loading: false });
        statusRequest = null;
      }
    })();
    return statusRequest;
  },
}));

/** True once the server reported the feature on. */
export const selectAiEnabled = (s: StatusState): boolean => s.status?.enabled === true;

// ------------------------------------------------------------ conversations

export interface AiContextInfo {
  /** Short label: "Visible range · 12 Mar – 4 Apr · 18 bars". */
  label: string;
  /** The brief as sent. */
  text: string;
  tokens: number;
  trimmed: readonly string[];
  /** Images attached with it. */
  images: number;
}

export interface UiMessage {
  id: string;
  /** `tool`: a chart action's result (shown as a chip, sent to the model). */
  role: 'user' | 'assistant' | 'tool';
  /** What the user typed / the answer so far. */
  text: string;
  /** Exactly what goes to the model for this message (user: brief + question). */
  content: string;
  images?: string[];
  context?: AiContextInfo;
  thinking?: string;
  /** Assistant only. */
  status?: 'streaming' | 'done' | 'stopped' | 'error';
  error?: string;
  model?: string;
  stats?: { evalTokens: number | null; durationMs: number | null };
  /** Assistant: chart tools it asked for. */
  toolCalls?: ToolCall[];
  /** Tool: which tool ran and whether it worked. */
  toolName?: string;
  ok?: boolean;
  /** Tool: the screen a screener tool ran (the chip offers "Open in screener"). */
  screenerSpec?: ScreenSpec;
  /** Tool: the alert `propose_alert` built (the chip offers "Review alert"). */
  alertForm?: FormState;
  /** Last assistant message of a question that changed the chart: what to undo. */
  changes?: AiChanges;
  changesUndone?: boolean;
}

export interface Conversation {
  /** Id of the thread (also its id on the server); set when the first question is asked. */
  id?: string;
  /** Symbol the thread is about. */
  symbol?: string;
  /** Title once renamed or opened from history; else derived from the first question. */
  title?: string;
  /** Last successful save (ms). */
  savedAt?: number;
  messages: UiMessage[];
  /** Key of the context last sent (symbol, interval, range); a change sends a new brief. */
  contextKey: string | null;
}

export interface TimeRange {
  from: number;
  to: number;
}

interface ChatState {
  byChart: Record<string, Conversation>;
  /** Range selected on each chart (engine `RANGE_TOOL`); questions are about it when set. */
  selection: Record<string, TimeRange>;
  /** Charts with a question in flight (streaming, running tools or waiting for the picture). */
  asking: Record<string, true>;
  /** Bumped to ask the panel to focus its question box. */
  focusTick: number;
  setAsking: (chartId: string, on: boolean) => void;
  update: (chartId: string, fn: (c: Conversation) => Conversation) => void;
  clear: (chartId: string) => void;
  setSelection: (chartId: string, range: TimeRange | null) => void;
  requestFocus: () => void;
}

export const EMPTY_CONVERSATION: Conversation = { messages: [], contextKey: null };

export const useAiChat = create<ChatState>()((set) => ({
  byChart: {},
  selection: {},
  asking: {},
  focusTick: 0,
  setAsking: (chartId, on) =>
    set((s) => {
      if (!!s.asking[chartId] === on) return s;
      const { [chartId]: _old, ...rest } = s.asking;
      return { asking: on ? { ...rest, [chartId]: true } : rest };
    }),
  setSelection: (chartId, range) =>
    set((s) => {
      const { [chartId]: _old, ...rest } = s.selection;
      return { selection: range ? { ...rest, [chartId]: range } : rest };
    }),
  requestFocus: () => set((s) => ({ focusTick: s.focusTick + 1 })),
  update: (chartId, fn) =>
    set((s) => ({
      byChart: { ...s.byChart, [chartId]: fn(s.byChart[chartId] ?? EMPTY_CONVERSATION) },
    })),
  clear: (chartId) =>
    set((s) => {
      const { [chartId]: _gone, ...rest } = s.byChart;
      return { byChart: rest };
    }),
}));
