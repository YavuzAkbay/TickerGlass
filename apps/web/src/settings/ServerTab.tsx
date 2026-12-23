import { Download, Eraser, LogOut, RefreshCw, Server } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { errorMessage } from '../api/client';
import { leaveAfterLogout, logout } from '../api/auth';
import { useIsAdmin } from '../auth/access';
import { clearUserCache } from '../auth/cacheGuard';
import { getPersistence } from '../persist/bootstrap';
import { useAuthStore } from '../store/auth';
import { clearMarketCache, fetchServerStatus, type ServerStatus } from '../api/server';
import { isDesktop } from '../desktop';
import { saveFile } from '../desktop/save';
import {
  checkForDesktopUpdate,
  installDesktopUpdate,
  progressText,
  type InstallProgress,
  type UpdateStatus,
} from '../desktop/updater';
import { checkForUpdate, type UpdateCheck } from '../api/updates';
import { useT, type MessageKey } from '../i18n';
import { ErrorBox } from '../ui/ErrorBox';
import { confirmDialog } from '../ui/Prompt';
import { Reveal } from '../ui/Reveal';
import { Skeleton } from '../ui/Skeleton';
import { toast } from '../ui/Toast';
import { ArchiveSection } from './ArchiveSection';
import { BackupsSection } from './BackupsSection';
import { SecSection } from './SecSection';
import { formatBytes } from './serverFormat';
import { ActionRow, BusyIcon, Group, Lead } from './serverUi';
import { StatusRow } from './StatusRow';

const DB_NAMES: Record<string, string> = { sqlite: 'SQLite', postgresql: 'PostgreSQL' };

/** "3d 4h" / "52m" for an uptime in seconds. */
function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/** The line under the install button: "Downloading… 42%", "Installing…", "Restarting…". */
type ServerSection = 'overview' | 'sec' | 'archive' | 'backups';
const SECTIONS: [ServerSection, MessageKey][] = [
  ['overview', 'srv.section.overview'],
  ['sec', 'srv.sec'],
  ['archive', 'arch.title'],
  ['backups', 'bak.title'],
];

/**
 * Settings → Server: the overview for everyone; admins also get SEC EDGAR, the history archive
 * and backups. All sections stay mounted, so a half-typed field and a running job's progress
 * survive looking at another one.
 */
export function ServerTab() {
  const t = useT();
  const admin = useIsAdmin();
  const [section, setSection] = useState<ServerSection>('overview');
  const tabs = useRef<HTMLDivElement>(null);

  const pick = (index: number, focus = false) => {
    const next = SECTIONS[(index + SECTIONS.length) % SECTIONS.length]!;
    setSection(next[0]);
    tabs.current?.closest('.dlg-settings-content')?.scrollTo(0, 0);
    if (focus) tabs.current?.querySelector<HTMLElement>(`#srv-tab-${next[0]}`)?.focus();
  };

  if (!admin) return <ServerOverview />;
  const at = SECTIONS.findIndex(([id]) => id === section);
  return (
    <>
      <div
        ref={tabs}
        className="srv-tabs"
        role="tablist"
        aria-label={t('srv.sections')}
        style={{ '--n': SECTIONS.length, '--at': at } as CSSProperties}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') pick(at + 1, true);
          else if (e.key === 'ArrowLeft') pick(at - 1, true);
        }}
      >
        {SECTIONS.map(([id, label], i) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`srv-tab-${id}`}
            aria-selected={id === section}
            aria-controls={`srv-panel-${id}`}
            tabIndex={id === section ? 0 : -1}
            onClick={() => pick(i)}
          >
            {t(label)}
          </button>
        ))}
      </div>
      {SECTIONS.map(([id]) => (
        <div
          key={id}
          // Animated when shown: `hidden` is display: none, so the entrance replays by itself.
          className="io-enter"
          role="tabpanel"
          id={`srv-panel-${id}`}
          aria-labelledby={`srv-tab-${id}`}
          hidden={id !== section}
        >
          {id === 'overview' ? (
            <ServerOverview />
          ) : id === 'sec' ? (
            <SecSection />
          ) : id === 'archive' ? (
            <ArchiveSection />
          ) : (
            <BackupsSection />
          )}
        </div>
      ))}
    </>
  );
}

/** What the instance runs and holds, plus maintenance actions. */
function ServerOverview() {
  const t = useT();
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'backup' | 'cache' | 'updates' | 'logout' | null>(null);
  const [update, setUpdate] = useState<UpdateCheck | null>(null);
  // Desktop app: an update found by the shell, and the progress of installing it.
  const [desktopUpdate, setDesktopUpdate] = useState<Extract<UpdateStatus, object> | null>(null);
  const [progress, setProgress] = useState<InstallProgress | null>(null);
  const authInfo = useAuthStore((s) => s.info);
  const admin = useIsAdmin();

  const load = () =>
    fetchServerStatus()
      .then((s) => {
        setStatus(s);
        setError(null);
      })
      .catch((err) => setError(errorMessage(err)));

  useEffect(() => void load(), []);

  const downloadBackup = () => {
    setBusy('backup');
    // A plain link download; errors surface as a JSON blob instead of a file.
    fetch('/api/server/backup')
      .then(async (res) => {
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`.trim());
        const blob = await res.blob();
        const name = `tickerglass-backup-${new Date().toISOString().slice(0, 10)}.db`;
        if ((await saveFile(blob, name)) === 'cancelled') return;
        toast(t('srv.backupDone'), 'success');
      })
      .catch((err) => toast(t('srv.backupFail', { error: errorMessage(err) }), 'error', 6000))
      .finally(() => setBusy(null));
  };

  const clearCache = async () => {
    const yes = await confirmDialog({
      title: t('srv.clearCacheConfirmTitle'),
      message: t('srv.clearCacheConfirmText'),
      okLabel: t('srv.clearCache'),
    });
    if (!yes) return;
    setBusy('cache');
    clearMarketCache()
      .then(() => {
        toast(t('srv.clearCacheDone'), 'success');
        void load();
      })
      .catch((err) => toast(t('srv.clearCacheFail', { error: errorMessage(err) }), 'error', 6000))
      .finally(() => setBusy(null));
  };

  const checkUpdates = () => {
    setBusy('updates');
    if (isDesktop()) {
      // Not the GitHub/Docker check: the desktop app updates itself (wired in a later phase).
      checkForDesktopUpdate()
        .then((r) => {
          if (r === 'unsupported') toast(t('srv.desktopUpdatesUnsupported'));
          else {
            setDesktopUpdate(r);
            if (!r.available) toast(t('srv.upToDate', { version: __APP_VERSION__ }), 'success');
          }
        })
        .catch((err) => toast(errorMessage(err), 'error'))
        .finally(() => setBusy(null));
      return;
    }
    checkForUpdate()
      .then(setUpdate)
      .catch((err) => toast(errorMessage(err), 'error'))
      .finally(() => setBusy(null));
  };

  const installDesktop = () => {
    setBusy('updates');
    setProgress({ phase: 'downloading', downloaded: 0 });
    installDesktopUpdate(setProgress)
      .catch((err) => toast(errorMessage(err), 'error', 8000))
      .finally(() => {
        setProgress(null);
        setBusy(null);
      });
  };

  const signOut = () => {
    setBusy('logout');
    // Save what is pending, sign out, then stop syncing so no page-hide flush rewrites the
    // cache after it is cleared: the next account on this browser must not see this one's
    // offline copy.
    const persistence = getPersistence();
    (persistence ? persistence.flushAll().catch(() => undefined) : Promise.resolve())
      .then(() => logout())
      .then(async (redirect) => {
        await persistence?.halt();
        clearUserCache(undefined, undefined, true);
        leaveAfterLogout(redirect);
      })
      .catch((err) => {
        setBusy(null);
        toast(errorMessage(err), 'error');
      });
  };

  const reload = () => {
    setError(null);
    void load();
  };

  if (error && !status) return <ErrorBox message={t('srv.loadFail', { error })} retry={reload} />;
  if (!status) return <Skeleton />;

  const alerts = status.alertsService;
  const counts = status.counts;
  const db = status.database;
  const n = (v: number | undefined) => (v ?? 0).toLocaleString('en-US');
  const uptime = status.uptimeSeconds;
  const canLogOut = status.auth.enabled && (authInfo?.logoutAvailable ?? true);

  return (
    <>
      <Group>
        <Lead
          icon={Server}
          title={`TickerGlass ${status.version}`}
          detail={uptime != null ? t('srv.upFor', { time: formatUptime(uptime) }) : undefined}
        >
          <button type="button" className="io-btn" disabled={busy !== null} onClick={checkUpdates}>
            <BusyIcon icon={RefreshCw} busy={busy === 'updates'} /> {t('srv.checkUpdates')}
          </button>
        </Lead>
        <Reveal open={update !== null}>
          <p className="srv-pad srv-hint" role="status">
            {update?.updateAvailable
              ? t('srv.updateAvailable', { version: update.latest ?? '' })
              : t('srv.upToDate', { version: update?.current ?? '' })}
            {update?.updateAvailable && update.releaseUrl ? (
              <>
                {' · '}
                <a href={update.releaseUrl} target="_blank" rel="noreferrer">
                  {t('srv.releaseNotes')}
                </a>
              </>
            ) : null}
          </p>
        </Reveal>
        <Reveal open={desktopUpdate?.available === true}>
          {desktopUpdate?.available ? (
            <div className="srv-feature">
              <div className="srv-lead-text">
                <span>{t('srv.updateAvailable', { version: desktopUpdate.version })}</span>
                {desktopUpdate.notes ? (
                  <span className="srv-hint" style={{ whiteSpace: 'pre-wrap' }}>
                    {desktopUpdate.notes}
                  </span>
                ) : null}
                {progress ? (
                  <span className="srv-hint" aria-live="polite">
                    {progressText(t, progress)}
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                className="io-btn io-btn-primary"
                disabled={busy !== null}
                onClick={installDesktop}
              >
                <BusyIcon icon={Download} busy={progress !== null} /> {t('srv.desktopInstall')}
              </button>
            </div>
          ) : null}
        </Reveal>
        <StatusRow
          label={t('srv.provider')}
          value={
            status.provider.name
              ? `${status.provider.name}${status.provider.configured ? '' : ` (${t('srv.notConfigured')})`}`
              : '—'
          }
        />
        {alerts ? (
          <StatusRow
            label={t('srv.alertsService')}
            value={
              <span className={alerts.online ? undefined : 'srv-warn'}>
                <i className={`srv-dot${alerts.online ? '' : ' srv-dot-off'}`} aria-hidden="true" />
                {alerts.online
                  ? `${t('srv.alertsOnline')}${alerts.version ? ` · ${alerts.version}` : ''}`
                  : t('srv.alertsOffline')}
              </span>
            }
          />
        ) : null}
        {db ? (
          <StatusRow
            label={t('srv.database')}
            value={`${DB_NAMES[db.kind] ?? db.kind}${db.sizeBytes !== null ? ` · ${formatBytes(db.sizeBytes)}` : ''}`}
          />
        ) : null}
        {counts ? (
          <StatusRow
            label={t('srv.dbBars')}
            value={`${n(counts['bars'])} · ${n(counts['series'])} ${t('srv.dbSeries')}`}
          />
        ) : null}
      </Group>
      {admin || canLogOut ? (
        <Group title={t('srv.maintenance')}>
          {admin ? (
            <>
              <ActionRow title={t('srv.backup')} hint={t('srv.backupHint')}>
                <button
                  type="button"
                  className="io-btn"
                  aria-label={t('srv.backup')}
                  disabled={busy !== null}
                  onClick={downloadBackup}
                >
                  <BusyIcon icon={Download} busy={busy === 'backup'} /> {t('srv.backupAction')}
                </button>
              </ActionRow>
              <ActionRow title={t('srv.clearCache')} hint={t('srv.clearCacheHint')}>
                <button
                  type="button"
                  className="io-btn"
                  aria-label={t('srv.clearCache')}
                  disabled={busy !== null}
                  onClick={() => void clearCache()}
                >
                  <BusyIcon icon={Eraser} busy={busy === 'cache'} /> {t('srv.clearCacheAction')}
                </button>
              </ActionRow>
            </>
          ) : null}
          {canLogOut ? (
            <ActionRow
              title={
                authInfo?.user
                  ? t('srv.signedInAs', {
                      name: authInfo.user.name,
                      method: t(`srv.method.${authInfo.user.method}`),
                    })
                  : t('srv.logout')
              }
              hint={t('srv.logoutHint')}
            >
              <button type="button" className="io-btn" disabled={busy !== null} onClick={signOut}>
                <BusyIcon icon={LogOut} busy={busy === 'logout'} /> {t('srv.logout')}
              </button>
            </ActionRow>
          ) : null}
        </Group>
      ) : null}
    </>
  );
}
