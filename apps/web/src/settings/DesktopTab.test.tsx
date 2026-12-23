import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAuthState } from '../api/auth';
import { visibleTabs } from '../dialogs/SettingsDialog';
import { translate } from '../i18n';
import { DesktopView, type DesktopViewProps } from './DesktopTab';

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params);

const PREFS = { keepRunningInBackground: true, startAtLogin: false, pauseNotifications: true };

const view = (over: Partial<DesktopViewProps> = {}): string =>
  renderToStaticMarkup(
    <DesktopView
      t={t}
      prefs={PREFS}
      loadError={null}
      busy={false}
      onChange={() => {}}
      onRetry={() => {}}
      {...over}
    />,
  );

describe('DesktopView', () => {
  it('shows the three toggles with the shell values', () => {
    const html = view();
    expect(html).toContain('Keep running in the menu bar when the window is closed');
    expect(html).toContain('Start at login');
    expect(html).toContain('Pause alert notifications');
    const boxes = [...html.matchAll(/<input[^>]*>/g)].map((m) => m[0]);
    expect(boxes).toHaveLength(3);
    expect(boxes[0]).toContain('checked');
    expect(boxes[1]).not.toContain('checked');
    expect(boxes[2]).toContain('checked');
  });

  it('offers the automatic update check only where updates can be installed', () => {
    expect(view()).not.toContain('Tell me about new versions');
    expect(view({ autoUpdate: true })).toContain('Tell me about new versions');
  });

  it('disables the toggles while a change is being saved', () => {
    expect(view({ busy: true }).match(/disabled/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('shows loading and a retryable error', () => {
    expect(view({ prefs: null })).toContain('Loading…');
    const html = view({ prefs: null, loadError: 'no ipc' });
    expect(html).toContain('Could not read the desktop settings: no ipc');
    expect(html).toContain('Try again');
  });
});

describe('the connection line', () => {
  it('is hidden without connection info and has no button without a handler', () => {
    expect(view()).not.toContain('Connection');
  });

  it('says it runs on this computer', () => {
    const html = view({ connection: { mode: 'local', host: '' }, onChangeConnection: () => {} });
    expect(html).toContain('Connection');
    expect(html).toContain('Running on this computer');
    expect(html).toContain('Change…');
  });

  it('names the server host in remote mode', () => {
    const html = view({
      connection: { mode: 'remote', host: 'nas.local:8000' },
      onChangeConnection: () => {},
    });
    expect(html).toContain('Connected to nas.local:8000');
    expect(html).toContain('Your data stays on that server');
    expect(html).toContain('Change…');
  });

  it('explains the remote alert limitation in remote mode only', () => {
    const remote = view({
      connection: { mode: 'remote', host: 'nas.local:8000' },
      onChangeConnection: () => {},
    });
    expect(remote).toContain('not shown when TickerGlass is quit');
    const local = view({ connection: { mode: 'local', host: '' }, onChangeConnection: () => {} });
    expect(local).not.toContain('not shown when TickerGlass is quit');
  });

  it('is not shown while loading or failed', () => {
    const connection = { mode: 'local', host: '' } as const;
    expect(view({ prefs: null, connection })).not.toContain('Running on this computer');
    expect(view({ prefs: null, loadError: 'x', connection })).not.toContain('Running on');
  });
});

describe('the Desktop tab', () => {
  const win: { __TICKERGLASS_DESKTOP__?: unknown } = {};
  beforeEach(() => vi.stubGlobal('window', win));
  afterEach(() => {
    delete win.__TICKERGLASS_DESKTOP__;
    vi.unstubAllGlobals();
  });
  const ids = () => visibleTabs(parseAuthState({ enabled: false })).map((d) => d.id);

  it('is offered only in the desktop app', () => {
    expect(ids()).not.toContain('desktop');
    win.__TICKERGLASS_DESKTOP__ = { version: '0.4.2', platform: 'macos', mode: 'local' };
    expect(ids()).toContain('desktop');
    win.__TICKERGLASS_DESKTOP__ = { version: '0.4.2', platform: 'macos', mode: 'remote' };
    expect(ids()).toContain('desktop');
  });
});
