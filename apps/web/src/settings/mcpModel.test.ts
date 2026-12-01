import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { parseCreated, parseToken, parseTokens, probeMcp, type McpToken } from '../api/mcpTokens';
import {
  activeCount,
  claudeCommand,
  endpointUrl,
  expiryDays,
  failureKey,
  jsonConfig,
  limitReached,
  nameProblem,
  rowOf,
  sortTokens,
  tokenStatus,
  withCreated,
  withRevoked,
} from './mcpModel';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const tok = (over: Partial<McpToken> = {}): McpToken => ({
  id: 'a',
  name: 'n',
  createdAt: '2026-11-20T10:00:00Z',
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  ...over,
});

afterEach(() => vi.unstubAllGlobals());

describe('parsing', () => {
  it('reads the camelCase wire format and nulls', () => {
    expect(
      parseToken({
        id: 'x',
        name: 'N',
        createdAt: '2026-11-20T10:00:00Z',
        lastUsedAt: '2026-11-21T10:00:00Z',
        expiresAt: null,
        revokedAt: null,
      }),
    ).toEqual({
      id: 'x',
      name: 'N',
      createdAt: '2026-11-20T10:00:00Z',
      lastUsedAt: '2026-11-21T10:00:00Z',
      expiresAt: null,
      revokedAt: null,
    });
  });

  it('drops malformed rows and tolerates a non-array', () => {
    expect(parseTokens([{ nope: 1 }, tok()])).toHaveLength(1);
    expect(parseTokens({ error: 1 })).toEqual([]);
  });

  it('a created answer needs the token', () => {
    expect(parseCreated({ ...tok(), token: 'tg_mcp_x' })?.token).toBe('tg_mcp_x');
    expect(parseCreated(tok())).toBeNull();
  });
});

describe('tokenStatus', () => {
  it('active, expired by date, revoked beats expired', () => {
    expect(tokenStatus(tok(), NOW)).toBe('active');
    expect(tokenStatus(tok({ expiresAt: '2027-01-01T00:00:00Z' }), NOW)).toBe('active');
    expect(tokenStatus(tok({ expiresAt: '2026-12-01T12:00:00Z' }), NOW)).toBe('expired');
    expect(tokenStatus(tok({ expiresAt: '2026-11-01T00:00:00Z' }), NOW)).toBe('expired');
    expect(
      tokenStatus(
        tok({ expiresAt: '2026-11-01T00:00:00Z', revokedAt: '2026-10-01T00:00:00Z' }),
        NOW,
      ),
    ).toBe('revoked');
  });

  it('counts only active tokens against the limit of 20', () => {
    const live = Array.from({ length: 19 }, (_, i) => tok({ id: `t${i}` }));
    const dead = [
      tok({ id: 'r', revokedAt: '2026-11-25T00:00:00Z' }),
      tok({ id: 'e', expiresAt: '2026-11-01T00:00:00Z' }),
    ];
    expect(activeCount([...live, ...dead], NOW)).toBe(19);
    expect(limitReached([...live, ...dead], NOW)).toBe(false);
    expect(limitReached([...live, tok({ id: 'x' }), ...dead], NOW)).toBe(true);
  });

  it('sorts active first, then expired, then revoked; newest first within a group', () => {
    const rows = [
      tok({ id: 'rev', revokedAt: '2026-11-25T00:00:00Z' }),
      tok({ id: 'old', createdAt: '2026-11-01T00:00:00Z' }),
      tok({ id: 'exp', expiresAt: '2026-11-30T00:00:00Z' }),
      tok({ id: 'new', createdAt: '2026-11-28T00:00:00Z' }),
    ];
    expect(sortTokens(rows, NOW).map((r) => r.id)).toEqual(['new', 'old', 'exp', 'rev']);
  });
});

describe('create form', () => {
  it('maps the select to days', () => {
    expect(expiryDays('never')).toBeNull();
    expect(expiryDays('30')).toBe(30);
    expect(expiryDays('90')).toBe(90);
    expect(expiryDays('365')).toBe(365);
    expect(expiryDays('weird')).toBeNull();
  });

  it('name rules follow the server: 1..80 after trimming, no control characters', () => {
    expect(nameProblem('  ')).toBe('mcp.error.nameRequired');
    expect(nameProblem('a'.repeat(81))).toBe('mcp.error.nameLong');
    expect(nameProblem('a'.repeat(80))).toBeNull();
    expect(nameProblem('bad\nname')).toBe('mcp.error.nameChars');
    expect(nameProblem(' Claude Code ')).toBeNull();
  });

  it('409 and a dead network have their own messages', () => {
    expect(failureKey(new ApiError('x', 409))).toBe('mcp.error.limit');
    expect(failureKey(new ApiError('x', 0))).toBe('mcp.error.network');
    expect(failureKey(new ApiError('x', 500))).toBeNull();
    expect(failureKey(new Error('x'))).toBeNull();
  });
});

describe('list updates', () => {
  it('a created token is listed without its plaintext, first', () => {
    const made = { ...tok({ id: 'n' }), token: 'tg_mcp_SECRET' };
    const next = withCreated([tok({ id: 'a' })], made);
    expect(next.map((r) => r.id)).toEqual(['n', 'a']);
    expect(JSON.stringify(next)).not.toContain('SECRET');
    expect(Object.keys(rowOf(made))).not.toContain('token');
  });

  it('revoking marks only that row, once', () => {
    const rows = [tok({ id: 'a' }), tok({ id: 'b', revokedAt: '2026-11-01T00:00:00Z' })];
    const next = withRevoked(rows, 'a', '2026-12-01T00:00:00Z');
    expect(next[0]?.revokedAt).toBe('2026-12-01T00:00:00Z');
    expect(withRevoked(next, 'b', '2026-12-02T00:00:00Z')[1]?.revokedAt).toBe(
      '2026-11-01T00:00:00Z',
    );
  });
});

describe('connection snippets', () => {
  it('the Claude Code command uses the origin and the bearer header', () => {
    expect(claudeCommand('https://tg.example.com', 'tg_mcp_x')).toBe(
      'claude mcp add --transport http tickerglass https://tg.example.com/api/mcp --header "Authorization: Bearer tg_mcp_x"',
    );
  });

  it('the JSON config is valid and has the same url and header', () => {
    const cfg = JSON.parse(jsonConfig('http://localhost:8080/', 'tg_mcp_x'));
    expect(cfg).toEqual({
      mcpServers: {
        tickerglass: {
          type: 'http',
          url: 'http://localhost:8080/api/mcp',
          headers: { Authorization: 'Bearer tg_mcp_x' },
        },
      },
    });
    expect(endpointUrl('https://a.b///')).toBe('https://a.b/api/mcp');
  });
});

describe('probeMcp', () => {
  it('404 means MCP is off; any other answer means it is served', async () => {
    for (const [status, want] of [
      [404, 'off'],
      [401, 'on'],
      [405, 'on'],
      [200, 'on'],
    ] as const) {
      const fetchMock = vi.fn().mockResolvedValue({ status });
      vi.stubGlobal('fetch', fetchMock);
      expect(await probeMcp()).toBe(want);
      expect(fetchMock).toHaveBeenCalledWith('/api/mcp', { method: 'GET', credentials: 'omit' });
    }
  });

  it('an unreachable server is unknown, not off', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('failed')));
    expect(await probeMcp()).toBe('unknown');
  });
});
