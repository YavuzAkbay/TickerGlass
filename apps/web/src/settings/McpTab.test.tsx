import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { parseTokens, type McpToken, type McpTokenCreated } from '../api/mcpTokens';
import { translate } from '../i18n';
import { copyFlow, createFlow, revokeFlow } from './mcpActions';
import { withCreated } from './mcpModel';
import { McpView, type McpViewProps } from './McpTab';

const requestJson = vi.hoisted(() => vi.fn());
const confirmDialog = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock('../api/client', async (orig) => ({
  ...(await orig<typeof import('../api/client')>()),
  requestJson,
}));
vi.mock('../ui/Prompt', () => ({ confirmDialog }));
vi.mock('../ui/Toast', () => ({ toast }));

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params);

const NOW = Date.parse('2026-12-01T12:00:00Z');
const row = (over: Record<string, unknown> = {}) => ({
  id: 'a',
  name: 'Claude Code',
  createdAt: '2026-11-20T10:00:00Z',
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  ...over,
});
const created = (over: Record<string, unknown> = {}): McpTokenCreated => ({
  ...(parseTokens([row({ id: 'n', name: 'Laptop' })])[0] as McpToken),
  token: 'tg_mcp_SECRETSECRETSECRET',
  ...over,
});

const view = (over: Partial<McpViewProps> = {}): string =>
  renderToStaticMarkup(
    <McpView
      t={t}
      tokens={parseTokens([row()])}
      loadError={null}
      endpoint="on"
      admin
      switching={false}
      onToggle={() => undefined}
      name=""
      expiry="never"
      busy={false}
      busyId={null}
      formError={null}
      created={null}
      origin="https://tg.example.com"
      now={NOW}
      onName={() => undefined}
      onExpiry={() => undefined}
      onSubmit={() => undefined}
      onRevoke={() => undefined}
      onCopy={() => undefined}
      onDismiss={() => undefined}
      onRetry={() => undefined}
      {...over}
    />,
  );

beforeEach(() => {
  requestJson.mockReset();
  confirmDialog.mockReset();
  toast.mockReset();
  vi.unstubAllGlobals();
});

describe('McpView list', () => {
  it('shows name, status, created, last used (never when null) and expiry', () => {
    const html = view({
      tokens: parseTokens([
        row({ id: '1', name: 'Fresh', expiresAt: '2027-01-01T00:00:00Z' }),
        row({ id: '2', name: 'Used', lastUsedAt: '2026-11-30T09:00:00Z' }),
      ]),
    });
    expect(html).toContain('Fresh');
    expect(html).toContain('Never used');
    expect(html).toContain('Last used ');
    expect(html).toContain('Expires ');
    expect(html).toContain('Does not expire');
    expect(html).toContain('Active');
    expect(html).toContain('data-status="active"');
    expect(html).toContain('>2 of 20<');
  });

  it('marks expired and revoked tokens, revoked has no revoke button, and they sort last', () => {
    const html = view({
      tokens: parseTokens([
        row({ id: 'r', name: 'Gone', revokedAt: '2026-11-25T00:00:00Z' }),
        row({ id: 'e', name: 'Stale', expiresAt: '2026-11-30T00:00:00Z' }),
        row({ id: 'a', name: 'Live' }),
      ]),
    });
    expect(html).toContain('data-status="expired"');
    expect(html).toContain('Expired ');
    expect(html).toContain('data-status="revoked"');
    expect(html.indexOf('Live')).toBeLessThan(html.indexOf('Stale'));
    expect(html.indexOf('Stale')).toBeLessThan(html.indexOf('Gone'));
    expect(html).toContain('aria-label="Revoke Live"');
    expect(html).toContain('aria-label="Revoke Stale"');
    expect(html).not.toContain('aria-label="Revoke Gone"');
    expect(html).toContain('>1 of 20<');
  });

  it('empty state uses the rs-empty style', () => {
    const html = view({ tokens: [] });
    expect(html).toContain('rs-empty');
    expect(html).toContain('No tokens yet');
  });

  it('loading and load error with a retry', () => {
    expect(view({ tokens: null })).toContain('Loading…');
    const html = view({ tokens: null, loadError: 'Network error: API unreachable' });
    expect(html).toContain('Could not load the tokens: Network error: API unreachable');
    expect(html).toContain('Try again');
  });

  it('admins get a switch, others the state, nobody a server variable', () => {
    const off = view({ endpoint: 'off' });
    expect(off).toContain('role="switch"');
    expect(off).not.toMatch(/MCP_[A-Z]+/);
    expect(view({ endpoint: 'on' })).toMatch(/role="switch"[^>]*checked=""/);
    const user = view({ endpoint: 'off', admin: false });
    expect(user).toContain(t('mcp.offUser'));
    expect(user).not.toContain('role="switch"');
    expect(view({ endpoint: 'unknown' })).not.toContain('mcp-status');
  });

  it('blocks creating at 20 active tokens and says why', () => {
    const many = parseTokens(Array.from({ length: 20 }, (_, i) => row({ id: `t${i}` })));
    const html = view({ tokens: many, name: 'x' });
    expect(html).toContain('You already have 20 active tokens. Revoke one first.');
    expect(html).toMatch(
      /<button[^>]*disabled=""[^>]*type="submit"|<button[^>]*type="submit"[^>]*disabled=""/,
    );
    // Revoked and expired ones do not count.
    const some = parseTokens([
      ...Array.from({ length: 19 }, (_, i) => row({ id: `t${i}` })),
      row({ id: 'x', revokedAt: '2026-11-25T00:00:00Z' }),
    ]);
    expect(view({ tokens: some, name: 'x' })).not.toContain('Revoke one first');
  });

  it('create form: expiry options, disabled until a name, shows the form error', () => {
    const html = view({ formError: 'You already have 20 active tokens. Revoke one first.' });
    for (const label of ['Never', 'In 30 days', 'In 90 days', 'In 365 days'])
      expect(html).toContain(`>${label}<`);
    expect(html).toMatch(
      /<button[^>]*disabled=""[^>]*type="submit"|<button[^>]*type="submit"[^>]*disabled=""/,
    );
    expect(html).toContain('data-testid="mcp-form-error"');
  });
});

describe('McpView new token', () => {
  it('is hidden until a token was created', () => {
    const html = view();
    expect(html).not.toContain('mcp-reveal');
    expect(html).not.toContain('SECRET');
  });

  it('shows the token once with the warning, Copy buttons and both snippets', () => {
    const html = view({ created: created() });
    expect(html).toContain('data-testid="mcp-reveal"');
    expect(html).toContain('Copy it now; it will not be shown again.');
    expect(html).toContain('value="tg_mcp_SECRETSECRETSECRET"');
    expect(html).toContain(
      'claude mcp add --transport http tickerglass https://tg.example.com/api/mcp --header &quot;Authorization: Bearer tg_mcp_SECRETSECRETSECRET&quot;',
    );
    expect(html).toContain('&quot;mcpServers&quot;');
    expect(html).toContain('&quot;url&quot;: &quot;https://tg.example.com/api/mcp&quot;');
    expect(html).toContain('Bearer tg_mcp_SECRETSECRETSECRET&quot;');
    expect(html.match(/ Copy</g)).toHaveLength(3);
    expect(html).toContain('Done, hide it');
  });

  it('never leaks the plaintext into the list rows', () => {
    const made = created();
    const html = view({ created: made, tokens: withCreated(parseTokens([row()]), made) });
    const list = html.slice(html.indexOf('<ul'), html.indexOf('</ul>'));
    expect(list).toContain('Laptop');
    expect(list).not.toContain('SECRET');
  });
});

describe('createFlow', () => {
  it('posts the trimmed name and the expiry in days, and returns the token', async () => {
    requestJson.mockResolvedValue({ ...row({ id: 'n', name: 'Laptop' }), token: 'tg_mcp_abc' });
    const r = await createFlow(t, '  Laptop  ', '90');
    expect(requestJson).toHaveBeenCalledWith('POST', '/me/mcp-tokens', {
      name: 'Laptop',
      expiresInDays: 90,
    });
    expect(r).toMatchObject({ created: { id: 'n', token: 'tg_mcp_abc' } });
  });

  it('leaves expiresInDays out for never', async () => {
    requestJson.mockResolvedValue({ ...row(), token: 'tg_mcp_abc' });
    await createFlow(t, 'x', 'never');
    expect(requestJson).toHaveBeenCalledWith('POST', '/me/mcp-tokens', { name: 'x' });
  });

  it('refuses an empty name without a request', async () => {
    expect(await createFlow(t, '   ', 'never')).toEqual({ error: 'Enter a name for the token.' });
    expect(requestJson).not.toHaveBeenCalled();
  });

  it('409 becomes the limit message, a dead network the network message', async () => {
    requestJson.mockRejectedValueOnce(new ApiError('at most 20 active tokens', 409));
    expect(await createFlow(t, 'x', 'never')).toEqual({
      error: 'You already have 20 active tokens. Revoke one first.',
    });
    requestJson.mockRejectedValueOnce(new ApiError('Network error: API unreachable', 0));
    expect(await createFlow(t, 'x', 'never')).toEqual({
      error: 'Could not reach the server. Check the connection and try again.',
    });
    requestJson.mockRejectedValueOnce(new ApiError('boom', 500));
    expect(await createFlow(t, 'x', 'never')).toEqual({
      error: 'Could not create the token: boom',
    });
  });

  it('an answer without a token is an error, not a half-created state', async () => {
    requestJson.mockResolvedValue(row());
    expect('error' in (await createFlow(t, 'x', 'never'))).toBe(true);
  });
});

describe('revokeFlow', () => {
  const token = parseTokens([row({ id: 'a/b', name: 'Laptop' })])[0] as McpToken;

  it('asks first; cancel sends nothing', async () => {
    confirmDialog.mockResolvedValue(false);
    expect(await revokeFlow(t, token)).toBe(false);
    expect(confirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({ danger: true, title: 'Revoke token?' }),
    );
    expect(requestJson).not.toHaveBeenCalled();
  });

  it('confirmed: DELETE with the id encoded, then a toast', async () => {
    confirmDialog.mockResolvedValue(true);
    requestJson.mockResolvedValue(undefined);
    expect(await revokeFlow(t, token)).toBe(true);
    expect(requestJson).toHaveBeenCalledWith('DELETE', '/me/mcp-tokens/a%2Fb');
    expect(toast).toHaveBeenCalledWith('Token "Laptop" revoked', 'success');
  });

  it('a failed revoke reports the error and returns false', async () => {
    confirmDialog.mockResolvedValue(true);
    requestJson.mockRejectedValue(new ApiError('token not found', 404));
    expect(await revokeFlow(t, token)).toBe(false);
    expect(toast).toHaveBeenCalledWith(
      'Could not revoke the token: token not found',
      'error',
      6000,
    );
  });
});

describe('copyFlow', () => {
  it('copies and confirms', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await copyFlow(t, 'tg_mcp_x')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('tg_mcp_x');
    expect(toast).toHaveBeenCalledWith('Copied to the clipboard', 'success');
  });

  it('says so when there is no clipboard (plain http) or it refuses', async () => {
    vi.stubGlobal('navigator', {});
    expect(await copyFlow(t, 'x')).toBe(false);
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    expect(await copyFlow(t, 'x')).toBe(false);
    expect(toast).toHaveBeenCalledWith('Could not copy to the clipboard', 'error');
  });
});
