import { useCallback, useEffect, useState } from 'react';
import { errorMessage } from '../api/client';
import { Section, Setting } from '../dialogs/controls';
import { connectionInfo, openModeChooser, type Connection } from '../desktop/connection';
import { isLocalDesktop } from '../desktop';
import {
  getDesktopPrefs,
  onDesktopPrefsChanged,
  setDesktopPrefs,
  type DesktopPrefs,
} from '../desktop/prefs';
import { autoUpdateCheck, setAutoUpdateCheck } from '../desktop/updateReminder';
import { useT } from '../i18n';
import { toast } from '../ui/Toast';

type Translate = ReturnType<typeof useT>;

export interface DesktopViewProps {
  t: Translate;
  /** null while loading. */
  prefs: DesktopPrefs | null;
  loadError: string | null;
  busy: boolean;
  onChange: (change: Partial<DesktopPrefs>) => void;
  onRetry: () => void;
  /** Read-only mode line; null hides it. */
  connection?: Connection | null;
  /** Opens the shell's chooser window. */
  onChangeConnection?: () => void;
  /** Automatic update check; null hides it (a remote server's page cannot install updates). */
  autoUpdate?: boolean | null;
  onAutoUpdate?: (on: boolean) => void;
}

/** The Desktop section for loaded preferences; state and saving come from the parent. */
export function DesktopView({
  t,
  prefs,
  loadError,
  busy,
  onChange,
  onRetry,
  connection = null,
  onChangeConnection,
  autoUpdate = null,
  onAutoUpdate,
}: DesktopViewProps) {
  if (loadError) {
    return (
      <div className="mcp-error" role="alert">
        <p>{t('desktop.loadFail', { error: loadError })}</p>
        <button type="button" className="io-btn" onClick={onRetry}>
          {t('desktop.retry')}
        </button>
      </div>
    );
  }
  if (!prefs) return <p className="dlg-note">{t('desktop.loading')}</p>;
  return (
    <>
      <p className="dlg-note">{t('desktop.intro')}</p>
      {connection && (
        <Section title={t('desktop.section.connection')}>
          <p className="dlg-note" data-testid="desktop-connection">
            <strong>
              {connection.mode === 'remote'
                ? t('desktop.connection.remote', { host: connection.host })
                : t('desktop.connection.local')}
            </strong>
            <br />
            {t(
              connection.mode === 'remote'
                ? 'desktop.connection.hint.remote'
                : 'desktop.connection.hint.local',
            )}
          </p>
          {onChangeConnection && (
            <button type="button" className="io-btn" onClick={onChangeConnection}>
              {t('desktop.connection.change')}
            </button>
          )}
        </Section>
      )}
      <Section title={t('desktop.section.background')}>
        <Setting
          checked={prefs.keepRunningInBackground}
          label={t('desktop.keepRunning')}
          hint={t('desktop.keepRunningHint')}
          disabled={busy}
          onChange={(keepRunningInBackground) => onChange({ keepRunningInBackground })}
        />
        <Setting
          checked={prefs.startAtLogin}
          label={t('desktop.startAtLogin')}
          hint={t('desktop.startAtLoginHint')}
          disabled={busy}
          onChange={(startAtLogin) => onChange({ startAtLogin })}
        />
      </Section>
      <Section title={t('desktop.section.notifications')}>
        <Setting
          checked={prefs.pauseNotifications}
          label={t('desktop.pause')}
          hint={t('desktop.pauseHint')}
          disabled={busy}
          onChange={(pauseNotifications) => onChange({ pauseNotifications })}
        />
        {connection?.mode === 'remote' && (
          <p className="dlg-note">{t('desktop.remoteAlertsNote')}</p>
        )}
      </Section>
      {autoUpdate !== null && (
        <Section title={t('desktop.section.updates')}>
          <Setting
            checked={autoUpdate}
            label={t('desktop.autoUpdate')}
            hint={t('desktop.autoUpdateHint')}
            onChange={(on) => onAutoUpdate?.(on)}
          />
        </Section>
      )}
    </>
  );
}

/** Settings → Desktop (desktop app only): the shell saves each change straight away. */
export function DesktopTab() {
  const t = useT();
  const [prefs, setPrefs] = useState<DesktopPrefs | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [autoUpdate, setAutoUpdate] = useState(autoUpdateCheck);

  const load = useCallback(() => {
    getDesktopPrefs().then(setPrefs, (err) => setLoadError(errorMessage(err)));
  }, []);
  const retry = () => {
    setLoadError(null);
    load();
  };

  useEffect(() => {
    load();
    // The tray's "Pause alert notifications" changes it behind this dialog's back.
    let off: (() => void) | null = null;
    let alive = true;
    onDesktopPrefsChanged(setPrefs).then(
      (fn) => (alive ? (off = fn) : fn()),
      () => {},
    );
    return () => {
      alive = false;
      off?.();
    };
  }, [load]);

  const change = async (patch: Partial<DesktopPrefs>) => {
    if (!prefs || busy) return;
    setBusy(true);
    try {
      setPrefs(await setDesktopPrefs(patch));
    } catch (err) {
      toast(t('desktop.saveFail', { error: errorMessage(err) }));
      load(); // show what is really set
    } finally {
      setBusy(false);
    }
  };

  const changeConnection = () => {
    openModeChooser().catch((err) =>
      toast(t('desktop.connection.fail', { error: errorMessage(err) })),
    );
  };

  return (
    <DesktopView
      t={t}
      connection={connectionInfo()}
      onChangeConnection={changeConnection}
      prefs={prefs}
      loadError={loadError}
      busy={busy}
      onChange={(patch) => void change(patch)}
      onRetry={retry}
      autoUpdate={isLocalDesktop() ? autoUpdate : null}
      onAutoUpdate={(on) => {
        setAutoUpdateCheck(on);
        setAutoUpdate(on);
      }}
    />
  );
}
