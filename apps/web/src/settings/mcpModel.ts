/** Pure helpers of Settings → MCP: token status, the create form, the connection snippets. */

import { ApiError } from '../api/client';
import {
  MAX_ACTIVE_TOKENS,
  MCP_PATH,
  NAME_MAX_LEN,
  type McpToken,
  type McpTokenCreated,
} from '../api/mcpTokens';
import type { MessageKey } from '../i18n';

export type TokenStatus = 'active' | 'expired' | 'revoked';

/** Revoked wins over expired: a revoked token stays revoked once its date passes. */
export function tokenStatus(t: McpToken, now: number = Date.now()): TokenStatus {
  if (t.revokedAt) return 'revoked';
  if (t.expiresAt && Date.parse(t.expiresAt) <= now) return 'expired';
  return 'active';
}

export const activeCount = (tokens: McpToken[], now: number = Date.now()): number =>
  tokens.filter((t) => tokenStatus(t, now) === 'active').length;

export const limitReached = (tokens: McpToken[], now: number = Date.now()): boolean =>
  activeCount(tokens, now) >= MAX_ACTIVE_TOKENS;

/** Active tokens first, then expired, then revoked; newest first within each. */
export function sortTokens(tokens: McpToken[], now: number = Date.now()): McpToken[] {
  const rank: Record<TokenStatus, number> = { active: 0, expired: 1, revoked: 2 };
  return [...tokens].sort(
    (a, b) =>
      rank[tokenStatus(a, now)] - rank[tokenStatus(b, now)] ||
      Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
}

/** What the expiry select offers: value is the select's string, days what the API takes. */
export const EXPIRY_OPTIONS: { value: string; days: number | null; label: MessageKey }[] = [
  { value: 'never', days: null, label: 'mcp.expiry.never' },
  { value: '30', days: 30, label: 'mcp.expiry.30' },
  { value: '90', days: 90, label: 'mcp.expiry.90' },
  { value: '365', days: 365, label: 'mcp.expiry.365' },
];

export const expiryDays = (value: string): number | null =>
  EXPIRY_OPTIONS.find((o) => o.value === value)?.days ?? null;

/** Why the name cannot be used, or null. The server trims and refuses control characters. */
export function nameProblem(raw: string): MessageKey | null {
  const name = raw.trim();
  if (!name) return 'mcp.error.nameRequired';
  if (name.length > NAME_MAX_LEN) return 'mcp.error.nameLong';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(name)) return 'mcp.error.nameChars';
  return null;
}

/** A failed create or list, in words: the limit (409) and the network get their own text. */
export function failureKey(err: unknown): MessageKey | null {
  if (err instanceof ApiError) {
    if (err.status === 409) return 'mcp.error.limit';
    if (err.status === 0) return 'mcp.error.network';
  }
  return null;
}

/** The list row of a created token: the plaintext is dropped, it must never reach list state. */
export function rowOf(created: McpTokenCreated): McpToken {
  const { token: _token, ...row } = created;
  return row;
}

/** The newly created row goes first; any older row with the same id is replaced. */
export const withCreated = (tokens: McpToken[], created: McpTokenCreated): McpToken[] => [
  rowOf(created),
  ...tokens.filter((t) => t.id !== created.id),
];

/** Mark a token revoked in the list without waiting for a reload. */
export const withRevoked = (tokens: McpToken[], id: string, at: string): McpToken[] =>
  tokens.map((t) => (t.id === id && !t.revokedAt ? { ...t, revokedAt: at } : t));

/** The endpoint URL AI clients use, on the origin the app is served from. */
export const endpointUrl = (origin: string): string => `${origin.replace(/\/+$/, '')}${MCP_PATH}`;

/** `claude mcp add` for Claude Code. */
export const claudeCommand = (origin: string, token: string): string =>
  `claude mcp add --transport http tickerglass ${endpointUrl(origin)} --header "Authorization: Bearer ${token}"`;

/** The JSON most clients take for a remote (HTTP) server; key names differ a little per client. */
export const jsonConfig = (origin: string, token: string): string =>
  JSON.stringify(
    {
      mcpServers: {
        tickerglass: {
          type: 'http',
          url: endpointUrl(origin),
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );

/** A date for the list; the empty string when it does not parse. */
export function formatDate(iso: string | null): string {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(ms) ? '' : new Date(ms).toLocaleDateString();
}

export function formatDateTime(iso: string | null): string {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(ms) ? '' : new Date(ms).toLocaleString();
}
