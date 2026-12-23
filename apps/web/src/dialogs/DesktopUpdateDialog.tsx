import { useState } from 'react';
import { errorMessage } from '../api/client';
import { installDesktopUpdate, progressText, type InstallProgress } from '../desktop/updater';
import { remindLater, type AvailableUpdate } from '../desktop/updateReminder';
import { useT } from '../i18n';
import { Modal } from '../ui/Modal';
import './dialogs.css';

const RELEASES = 'https://github.com/YavuzAkbay/TickerGlass/releases';

/** Desktop app: a new version was found. Install it now, or be reminded tomorrow. */
export default function DesktopUpdateDialog({
  onClose,
  arg,
}: {
  onClose: () => void;
  arg?: unknown;
}) {
  const t = useT();
  const update = arg as AvailableUpdate;
  const [progress, setProgress] = useState<InstallProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const later = () => {
    // Installing cannot be stopped half way: the app restarts itself.
    if (progress) return;
    remindLater(update.version);
    onClose();
  };
  const install = () => {
    setError(null);
    setProgress({ phase: 'downloading', downloaded: 0 });
    installDesktopUpdate(setProgress)
      .catch((err) => setError(errorMessage(err)))
      .finally(() => setProgress(null));
  };

  return (
    <Modal
      title={t('update.title')}
      onClose={later}
      width={460}
      footer={
        <>
          <button type="button" className="io-btn" disabled={progress !== null} onClick={later}>
            {t('update.later')}
          </button>
          <button
            type="button"
            className="io-btn io-btn-primary"
            disabled={progress !== null}
            onClick={install}
          >
            {t('srv.desktopInstall')}
          </button>
        </>
      }
    >
      <div className="upd">
        <p className="upd-lead">
          {t('update.lead', { version: update.version, current: __APP_VERSION__ })}{' '}
          <a href={`${RELEASES}/tag/v${update.version}`} target="_blank" rel="noreferrer">
            {t('update.whatsNew')}
          </a>
        </p>
        {update.notes ? <div className="upd-notes">{update.notes}</div> : null}
        <p className="dlg-note" aria-live="polite">
          {progress ? progressText(t, progress) : t('update.hint')}
        </p>
        {error ? (
          <p className="upd-error" role="alert">
            {t('update.failed', { error })}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
