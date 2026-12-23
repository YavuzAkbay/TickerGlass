import { describe, expect, it } from 'vitest';
import { parseAuthState } from '../api/auth';
import { visibleTabs } from './SettingsDialog';

const ids = (raw: unknown) => visibleTabs(parseAuthState(raw)).map((t) => t.id);

describe('visibleTabs', () => {
  it('older API or open mode without a user: neither Account nor Users', () => {
    expect(ids({ enabled: false })).not.toContain('account');
    expect(ids({ enabled: false })).not.toContain('users');
    expect(visibleTabs(null).map((t) => t.id)).not.toContain('users');
  });

  it('MCP is offered to everyone: any user manages their own tokens', () => {
    const user = { id: 'u', name: 'U', role: 'user' };
    expect(ids({ enabled: true, authed: true, user })).toContain('mcp');
    expect(ids({ enabled: false })).toContain('mcp');
    expect(visibleTabs(null).map((t) => t.id)).toContain('mcp');
  });

  it('Digest sits right after Alerts for everyone', () => {
    const order = ids({ enabled: false });
    expect(order.indexOf('digest')).toBe(order.indexOf('alerts') + 1);
    expect(visibleTabs(null).map((t) => t.id)).toContain('digest');
  });

  it('Channels follows Digest for everyone', () => {
    const order = ids({ enabled: false });
    expect(order.indexOf('channels')).toBe(order.indexOf('digest') + 1);
  });

  it('a signed-in user gets Account; only admins who can manage users get Users', () => {
    const user = { id: 'u', name: 'U', role: 'user' };
    expect(ids({ enabled: true, authed: true, user })).toContain('account');
    expect(ids({ enabled: true, authed: true, user })).not.toContain('users');
    expect(
      ids({
        enabled: true,
        authed: true,
        user: { ...user, role: 'admin' },
        canManageUsers: true,
      }),
    ).toContain('users');
  });
});
