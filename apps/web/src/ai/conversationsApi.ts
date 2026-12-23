/** Typed calls for saved Ask AI conversations (docs/design/roadmap-v4.md, D6a). */
import { requestJson, type RequestOptions } from '../api/client';

type Opts = Pick<RequestOptions, 'signal'>;
const seg = encodeURIComponent;
const BASE = '/ai/conversations';

export interface ConversationSummary {
  id: string;
  symbol: string;
  title: string;
  model: string | null;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

/** The slim stored copy of a message (see `slimMessages`); the server keeps it as JSON. */
export interface SavedMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  text: string;
  content: string;
  context?: { label: string; tokens: number; trimmed: string[]; images: number };
  thinking?: string;
  status?: 'streaming' | 'done' | 'stopped' | 'error';
  error?: string;
  model?: string;
  stats?: { evalTokens: number | null; durationMs: number | null };
  toolCalls?: { name: string; arguments: Record<string, unknown> }[];
  toolName?: string;
  ok?: boolean;
}

export interface ConversationFull extends ConversationSummary {
  messages: SavedMessage[];
}

export interface ConversationPut {
  symbol: string;
  title: string;
  model?: string;
  messages: SavedMessage[];
}

export const MAX_LIST = 300;

/** Newest first, no messages. `symbol` is an exact filter (the server uppercases it). */
export const listConversations = (
  q: { symbol?: string; limit?: number } = {},
  o?: Opts,
): Promise<{ items: ConversationSummary[] }> =>
  requestJson('GET', BASE, undefined, {
    ...o,
    query: { symbol: q.symbol, limit: q.limit },
  });
export const getConversation = (id: string, o?: Opts) =>
  requestJson<ConversationFull>('GET', `${BASE}/${seg(id)}`, undefined, o);
/** Upsert; 413 = too big, 422 = empty title. */
export const putConversation = (id: string, body: ConversationPut, o?: Opts) =>
  requestJson<ConversationSummary>('PUT', `${BASE}/${seg(id)}`, body, o);
export const patchConversation = (id: string, body: { title: string }, o?: Opts) =>
  requestJson<ConversationSummary>('PATCH', `${BASE}/${seg(id)}`, body, o);
export const deleteConversation = (id: string, o?: Opts) =>
  requestJson<void>('DELETE', `${BASE}/${seg(id)}`, undefined, o);
export const deleteConversationsBySymbol = (symbol: string, o?: Opts) =>
  requestJson<void>('DELETE', BASE, undefined, { ...o, query: { symbol } });
