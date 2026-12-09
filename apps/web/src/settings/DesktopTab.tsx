import { useCallback, useEffect, useState } from 'react';
import { errorMessage } from '../api/client';
import { Section, Setting } from '../dialogs/controls';
import {
  getDesktopPrefs,
  onDesktopPrefsChanged,
  setDesktopPrefs,
  type DesktopPrefs,
} from '../desktop/prefs';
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
}

/** The Desktop section for loaded preferences; state and saving come from the parent. */
export function DesktopView({ t, prefs, loadError, busy, onChange, onRetry }: DesktopViewProps) {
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
      </Section>
    </>
  );
}

/** Settings → Desktop (desktop app only): the shell saves each change straight away. */
export function DesktopTab() {
  const t = useT();
  const [prefs, setPrefs] = useState<DesktopPrefs | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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

  return (
    <DesktopView
      t={t}
      prefs={prefs}
      loadError={loadError}
      busy={busy}
      onChange={(patch) => void change(patch)}
      onRetry={retry}
    />
  );
}
