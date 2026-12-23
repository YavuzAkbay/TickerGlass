/**
 * MCP tokens of the signed-in user (docs/design/mcp-server.md section 3). The routes take the
 * normal session and work whether or not the server serves `/api/mcp` (`MCP_ENABLED`).
 */

import { ApiError, requestJson } from './client';

/** The most active tokens one user can have (the server answers 409 beyond it). */
export const MAX_ACTIVE_TOKENS = 20;
/** Longest token name the server accepts. */
export const NAME_MAX_LEN = 80;
/** Longest expiry the server accepts, in days. */
export const MAX_EXPIRES_DAYS = 365;

/** One row of `GET /api/me/mcp-tokens` (never carries the token itself). */
export interface McpToken {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

/** The answer of creating a token: the row plus the plaintext, which exists only in this answer. */
export interface McpTokenCreated extends McpToken {
  token: string;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export function parseToken(raw: unknown): McpToken | null {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = str(r.id);
  const createdAt = str(r.createdAt);
  if (!id || !createdAt) return null;
  return {
    id,
    name: str(r.name) ?? '',
    createdAt,
    lastUsedAt: str(r.lastUsedAt),
    expiresAt: str(r.expiresAt),
    revokedAt: str(r.revokedAt),
  };
}

export function parseTokens(raw: unknown): McpToken[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(parseToken).filter((t): t is McpToken => t !== null);
}

export function parseCreated(raw: unknown): McpTokenCreated | null {
  const row = parseToken(raw);
  const token = str((raw as { token?: unknown } | null)?.token);
  return row && token ? { ...row, token } : null;
}

export const listTokens = (): Promise<McpToken[]> =>
  requestJson<unknown>('GET', '/me/mcp-tokens').then(parseTokens);

/** Create a token; `expiresInDays` null means it never expires. */
export const createToken = async (
  name: string,
  expiresInDays: number | null,
): Promise<McpTokenCreated> => {
  const raw = await requestJson<unknown>('POST', '/me/mcp-tokens', {
    name,
    ...(expiresInDays !== null ? { expiresInDays } : {}),
  });
  const created = parseCreated(raw);
  if (!created) throw new ApiError('Unexpected answer from the server', 0);
  return created;
};

/** Revoke a token (idempotent on the server). */
export const revokeToken = (id: string): Promise<void> =>
  requestJson('DELETE', `/me/mcp-tokens/${encodeURIComponent(id)}`);

/** The endpoint AI clients connect to, same origin as the app. */
export const MCP_PATH = '/api/mcp';

/** Whether AI clients can connect; `unknown` when the server does not say. */
export type McpStatus = 'on' | 'off' | 'unknown';

const statusOf = (body: { enabled?: unknown } | undefined): McpStatus =>
  typeof body?.enabled === 'boolean' ? (body.enabled ? 'on' : 'off') : 'unknown';

export async function fetchMcpStatus(): Promise<McpStatus> {
  try {
    return statusOf(await requestJson('GET', '/server/mcp'));
  } catch {
    return 'unknown';
  }
}

/** Turn MCP on or off for the whole server (admin); at once. */
export async function setMcpEnabled(enabled: boolean): Promise<McpStatus> {
  return statusOf(await requestJson('PUT', '/server/mcp', { enabled }));
}
