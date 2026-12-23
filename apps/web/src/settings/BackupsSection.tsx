import {
  ChevronDown,
  DatabaseBackup,
  Download,
  Lock,
  Play,
  PlugZap,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { saveFile } from '../desktop/save';
import {
  cancelRestore,
  fetchBackupFile,
  fetchBackupRun,
  fetchBackups,
  isBackupsUnavailable,
  saveBackupConfig,
  startBackupRun,
  stageRestore,
  testBackupTargets,
  uploadRestore,
  type BackupChange,
  type BackupFile,
  type BackupRun,
  type BackupsState,
  type PendingRestore,
  type TargetTest,
} from '../api/backups';
import { ApiError, errorMessage } from '../api/client';
import { restartServer, waitForRestart } from '../api/restart';
import { useT } from '../i18n';
import { ErrorBox } from '../ui/ErrorBox';
import { confirmDialog } from '../ui/Prompt';
import { Reveal } from '../ui/Reveal';
import { Skeleton } from '../ui/Skeleton';
import { toast } from '../ui/Toast';
import { BackupSetup } from './BackupSetup';
import {
  activeRun,
  backupsMode,
  formatBackupTime,
  isBackupRunning,
  isRunning,
  newestFirst,
  retentionProblems,
  RUN_POLL_MS,
  runProblems,
  runStatusKey,
  targetLabel,
} from './backupsModel';
import { formatBytes } from './serverFormat';
import { ActionRow, BusyIcon, Group, Lead, Switch } from './serverUi';

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const fileKey = (f: Pick<BackupFile, 'target' | 'name'>) => `${f.target}/${f.name}`;
const restoreKey = (f: BackupFile) => `restore ${fileKey(f)}`;

/** Stored backups listed before "Show all". */
const FILES_SHOWN = 5;

export interface BackupsViewProps {
  state: BackupsState;
  /** The backup in progress, if any. */
  running: BackupRun | null;
  /** What is being done right now (`run`, `test`, `save`, `restart`, `upload`, `cancel`, a file key for its
   *  download or its restore key). */
  busy: string | null;
  tests: readonly TargetTest[] | null;
  passphrase: string;
  onPassphrase: (value: string) => void;
  onRun: () => void;
  onTest: () => void;
  onDownload: (file: BackupFile) => void;
  onRestore: (file: BackupFile) => void;
  onRestoreFile: (file: File) => void;
  onCancelPending: () => void;
  onRestart: () => void;
  /** Resolves to whether it was saved. */
  onSave: (change: BackupChange) => Promise<boolean>;
}

/** The Backups section for a loaded status; all state and actions come from the parent. */
export function BackupsView({
  state,
  running,
  busy,
  tests,
  passphrase,
  onPassphrase,
  onRun,
  onTest,
  onDownload,
  onRestore,
  onRestoreFile,
  onCancelPending,
  onRestart,
  onSave,
}: BackupsViewProps) {
  const t = useT();
  const picker = useRef<HTMLInputElement>(null);
  const [all, setAll] = useState(false);
  const mode = backupsMode(state);
  const idle = busy === null;

  if (mode === 'unsupported')
    return (
      <Group>
        <p className="srv-pad srv-hint" data-testid="bak-unsupported">
          {t('bak.unsupported')}
        </p>
      </Group>
    );

  const enabled = mode === 'enabled';
  const config = state.config;
  /** Switched on, though a secret to enter again may hold it up. */
  const on = config?.enabled ?? enabled;
  const files = newestFirst(state.files);
  const last = state.last;
  const problems = runProblems(last);
  const cleanup = retentionProblems(last);
  const sched = state.schedule;
  const inProgress = isBackupRunning(state, running);
  const lastRestore = state.lastRestore;

  const settled = last && last.status !== 'running' ? last : null;
  const failed = settled?.status === 'failed' || settled?.status === 'partial';
  const scheduleText = sched
    ? t('bak.scheduleLine', { at: sched.at, tz: sched.tz }).trim() +
      (sched.next
        ? // Same zone as the "Daily at" part, not the browser's.
          ` · ${t('bak.scheduleNext', { time: formatBackupTime(sched.next, sched.tz || undefined) })}`
        : '')
    : null;

  const fileRow = (f: BackupFile) => (
    <li key={fileKey(f)} className="srv-item">
      <div className="srv-lead-text">
        <span>
          {formatBackupTime(f.createdAt) || f.name}
          {f.encrypted ? (
            <span className="srv-lock" title={t('bak.encrypted')} aria-label={t('bak.encrypted')}>
              <Lock size={12} />
            </span>
          ) : null}
        </span>
        <span className="srv-hint">
          {targetLabel(state.targets, f.target)} · {formatBytes(f.size)}
        </span>
      </div>
      <button
        type="button"
        className="io-icon-btn"
        aria-label={t('bak.download')}
        title={t('bak.download')}
        disabled={!idle}
        onClick={() => onDownload(f)}
      >
        <BusyIcon icon={Download} busy={busy === fileKey(f)} size={15} />
      </button>
      <button type="button" className="io-btn" disabled={!idle} onClick={() => onRestore(f)}>
        <BusyIcon icon={RotateCcw} busy={busy === restoreKey(f)} size={13} /> {t('bak.restore')}
      </button>
    </li>
  );

  return (
    <>
      <Reveal open={state.pending !== null} className="srv-banner">
        {state.pending ? (
          <div className="srv-banner-in" role="status" data-testid="bak-pending">
            <p>
              {t(state.canRestart ? 'bak.pending' : 'bak.pendingManual', {
                source: state.pending.source || '—',
                time: formatBackupTime(state.pending.stagedAt) || '—',
              })}
            </p>
            <button type="button" className="io-btn" disabled={!idle} onClick={onCancelPending}>
              <BusyIcon icon={X} busy={busy === 'cancel'} /> {t('bak.pendingCancel')}
            </button>
            {state.canRestart ? (
              <button
                type="button"
                className="io-btn io-btn-primary"
                disabled={!idle || inProgress}
                onClick={onRestart}
              >
                <BusyIcon icon={RotateCcw} busy={busy === 'restart'} />{' '}
                {t(busy === 'restart' ? 'bak.restarting' : 'bak.restartNow')}
              </button>
            ) : null}
          </div>
        ) : null}
      </Reveal>

      <Group>
        <Lead
          icon={DatabaseBackup}
          tone={(failed && !inProgress && on) || config?.problem ? 'error' : undefined}
          title={t('bak.auto')}
          detail={on && !config?.problem ? scheduleText : t('bak.autoOff')}
        >
          {config ? (
            <Switch
              label={t('bak.auto')}
              checked={on}
              disabled={!idle}
              onChange={(next) =>
                void onSave(next && !enabled ? { enabled: true, tz: zone() } : { enabled: next })
              }
            />
          ) : null}
        </Lead>
        {config?.problem ? (
          <p className="srv-pad srv-hint srv-warn" role="alert" data-testid="bak-problem">
            {t(`bak.problem.${config.problem}`)}
          </p>
        ) : null}
        {enabled ? (
          <ActionRow
            title={
              inProgress ? (
                <span role="status" data-testid="bak-running">
                  {t('bak.running')}
                </span>
              ) : (
                `${t('bak.lastRun')}: ${t(settled ? runStatusKey(settled.status) : 'bak.noRuns').toLowerCase()}`
              )
            }
            hint={
              settled && !inProgress
                ? formatBackupTime(settled.finishedAt ?? settled.startedAt) || '—'
                : undefined
            }
          >
            <button
              type="button"
              className="io-btn"
              disabled={!idle || inProgress}
              onClick={onRun}
              data-testid="bak-run"
            >
              <BusyIcon icon={Play} busy={inProgress || busy === 'run'} /> {t('bak.runNow')}
            </button>
          </ActionRow>
        ) : null}
        {enabled && settled && problems.length ? (
          <p className="srv-pad srv-hint srv-warn" data-testid="bak-problems">
            {problems.join(' · ')}
          </p>
        ) : null}
        {enabled && settled && cleanup.length ? (
          <p className="srv-pad srv-hint srv-warn" data-testid="bak-cleanup-problems">
            {t('bak.retentionFailed', { detail: cleanup.join(' · ') })}
          </p>
        ) : null}
        {lastRestore ? (
          <p
            className={`srv-pad srv-hint${lastRestore.status === 'failed' ? ' srv-warn' : ''}`}
            role="status"
            data-testid="bak-last-restore"
            data-status={lastRestore.status}
          >
            {lastRestore.status === 'applied'
              ? t('bak.lastRestoreApplied', {
                  source: lastRestore.source || '—',
                  time: formatBackupTime(lastRestore.at) || '—',
                })
              : t('bak.lastRestoreFailed', {
                  source: lastRestore.source || '—',
                  time: formatBackupTime(lastRestore.at) || '—',
                  error: lastRestore.error ?? t('bak.lastRestoreFailedNoDetail'),
                })}
            {lastRestore.status === 'applied' && lastRestore.preRestore
              ? ` ${t('bak.lastRestoreKept', { copy: lastRestore.preRestore })}`
              : ''}
          </p>
        ) : null}
        {state.fileErrors.map((e) => (
          <p
            key={e.target}
            className="srv-pad srv-hint srv-warn"
            role="alert"
            data-testid="bak-file-error"
          >
            {t('bak.fileError', {
              target: targetLabel(state.targets, e.target),
              error: e.error || t('bak.testFailNoDetail'),
            })}
          </p>
        ))}
      </Group>

      {files.length || enabled ? (
        <Group title={t('bak.files')}>
          {files.length ? (
            <ul className="srv-list" data-testid="bak-files">
              {files.slice(0, FILES_SHOWN).map(fileRow)}
            </ul>
          ) : (
            <p className="srv-pad srv-hint">{t('bak.noFiles')}</p>
          )}
          {files.length > FILES_SHOWN ? (
            <>
              <Reveal open={all}>
                <ul className="srv-list">{files.slice(FILES_SHOWN).map(fileRow)}</ul>
              </Reveal>
              <button
                type="button"
                className="srv-more"
                aria-expanded={all}
                onClick={() => setAll(!all)}
              >
                {all ? t('bak.showFewer') : t('bak.showAll', { count: files.length })}
                <ChevronDown size={14} />
              </button>
            </>
          ) : null}
        </Group>
      ) : null}

      {config && on ? (
        <Group title={t('bak.setup')}>
          <BackupSetup state={state} config={config} disabled={!idle} onSave={onSave} />
          <div className="srv-feature">
            <div className="srv-feature-status" role="status">
              <Reveal open={!!tests?.length}>
                {tests?.map((r) => (
                  <p key={r.kind} className={`srv-hint${r.ok ? '' : ' srv-warn'}`}>
                    {r.ok
                      ? t('bak.testOk', { target: r.label || targetLabel(state.targets, r.kind) })
                      : t('bak.testFail', {
                          target: r.label || targetLabel(state.targets, r.kind),
                          error: r.error ?? t('bak.testFailNoDetail'),
                        })}
                  </p>
                ))}
              </Reveal>
            </div>
            <button type="button" className="io-btn" disabled={!idle} onClick={onTest}>
              <BusyIcon icon={PlugZap} busy={busy === 'test'} /> {t('bak.test')}
            </button>
          </div>
        </Group>
      ) : null}

      <Group title={t('bak.restoreTitle')}>
        <div className="srv-field">
          <label htmlFor="bak-passphrase">{t('bak.passphrase')}</label>
          <div className="srv-field-line">
            <input
              id="bak-passphrase"
              type="password"
              className="io-input"
              autoComplete="off"
              value={passphrase}
              onChange={(e) => onPassphrase(e.target.value)}
              disabled={!idle}
            />
            <input
              ref={picker}
              type="file"
              hidden
              aria-label={t('bak.restoreFromFile')}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) onRestoreFile(file);
              }}
            />
            <button
              type="button"
              className="io-btn"
              disabled={!idle}
              onClick={() => picker.current?.click()}
            >
              <BusyIcon icon={Upload} busy={busy === 'upload'} /> {t('bak.restoreFromFile')}
            </button>
          </div>
          <p className="srv-hint">{t('bak.passphraseHint')}</p>
        </div>
      </Group>
    </>
  );
}

/** Settings → Server → Backups (admin): the scheduled-backup status and its actions. */
export function BackupsSection() {
  const t = useT();
  const [state, setState] = useState<BackupsState | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [localRun, setLocalRun] = useState<BackupRun | null>(null);
  const [tests, setTests] = useState<TargetTest[] | null>(null);
  const [passphrase, setPassphrase] = useState('');

  const load = () =>
    fetchBackups()
      .then((s) => {
        setState(s);
        setError(null);
        return s;
      })
      .catch((err) => {
        if (isBackupsUnavailable(err)) setUnavailable(true);
        else setError(errorMessage(err));
        return null;
      });

  useEffect(() => void load(), []);

  const running = state ? activeRun(state, localRun) : localRun;
  const runId = running?.id ?? null;

  // Poll the running backup until it settles, then refresh the whole status.
  useEffect(() => {
    if (!runId) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      fetchBackupRun(runId)
        .then((run) => {
          if (stop) return;
          if (isRunning(run)) {
            setLocalRun(run);
            timer = setTimeout(tick, RUN_POLL_MS);
            return;
          }
          setLocalRun(null);
          toast(
            t(
              run.status === 'ok'
                ? 'bak.runDone'
                : run.status === 'partial'
                  ? 'bak.runPartial'
                  : 'bak.runFailed',
            ),
            run.status === 'ok' ? 'success' : 'error',
            run.status === 'ok' ? undefined : 6000,
          );
          void load();
        })
        .catch((err) => {
          if (stop) return;
          // A vanished run cannot be polled any longer; anything else is likely transient.
          if (err instanceof ApiError && err.status === 404) {
            setLocalRun(null);
            void load();
          } else timer = setTimeout(tick, RUN_POLL_MS);
        });
    };
    timer = setTimeout(tick, RUN_POLL_MS);
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
    // `load` and `t` are stable enough for a poll loop keyed by the run id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  if (unavailable)
    return (
      <Group>
        <p className="srv-pad srv-hint">{t('bak.unavailable')}</p>
      </Group>
    );
  if (error && !state)
    return <ErrorBox message={t('bak.loadFail', { error })} retry={() => void load()} />;
  if (!state) return <Skeleton />;

  const run = () => {
    setBusy('run');
    startBackupRun()
      .then((id) => {
        toast(t('bak.runStarted'), 'success');
        setLocalRun({
          id,
          startedAt: new Date().toISOString(),
          finishedAt: null,
          trigger: 'manual',
          status: 'running',
          fileName: null,
          size: null,
          results: [],
          error: null,
        });
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 409) {
          toast(t('bak.runBusy'), 'info');
          void load();
        } else toast(t('bak.runFail', { error: errorMessage(err) }), 'error', 6000);
      })
      .finally(() => setBusy(null));
  };

  const save = async (change: BackupChange): Promise<boolean> => {
    setBusy('save');
    setTests(null);
    try {
      const next = await saveBackupConfig(change);
      setState(next);
      // Just switched on: the first copy right away, not tonight.
      if (change.enabled && next.enabled && !next.last) run();
      else setBusy(null);
      return true;
    } catch (err) {
      toast(t('bak.saveFail', { error: errorMessage(err) }), 'error', 8000);
      setBusy(null);
      return false;
    }
  };

  const test = () => {
    setBusy('test');
    setTests(null);
    testBackupTargets()
      .then(setTests)
      .catch((err) => toast(t('bak.testError', { error: errorMessage(err) }), 'error', 6000))
      .finally(() => setBusy(null));
  };

  const download = (f: BackupFile) => {
    setBusy(fileKey(f));
    // Same blob download as "Download backup"; errors surface as a toast instead of a file.
    fetchBackupFile(f.target, f.name)
      .then((blob) => saveFile(blob, f.name))
      .catch((err) => toast(t('bak.downloadFail', { error: errorMessage(err) }), 'error', 6000))
      .finally(() => setBusy(null));
  };

  const staged = (pending: PendingRestore | null) => {
    setState((s) => (s ? { ...s, pending } : s));
    toast(t(state.canRestart ? 'bak.restoreStaged' : 'bak.restoreStagedManual'), 'success');
    void load();
  };

  const restore = async (f: BackupFile) => {
    const yes = await confirmDialog({
      title: t('bak.restoreConfirmTitle'),
      message: t('bak.restoreConfirmText', { date: formatBackupTime(f.createdAt) || f.name }),
      okLabel: t('bak.restore'),
      danger: true,
    });
    if (!yes) return;
    setBusy(restoreKey(f));
    stageRestore(f.target, f.name)
      .then(staged)
      .catch((err) => toast(t('bak.restoreFail', { error: errorMessage(err) }), 'error', 6000))
      .finally(() => setBusy(null));
  };

  const restoreFile = async (file: File) => {
    const yes = await confirmDialog({
      title: t('bak.restoreConfirmTitle'),
      message: t('bak.restoreConfirmFileText', { date: file.name }),
      okLabel: t('bak.restore'),
      danger: true,
    });
    if (!yes) return;
    setBusy('upload');
    uploadRestore(file, passphrase)
      .then((pending) => {
        setPassphrase('');
        staged(pending);
      })
      .catch((err) => toast(t('bak.restoreFail', { error: errorMessage(err) }), 'error', 6000))
      .finally(() => setBusy(null));
  };

  const restart = async () => {
    const yes = await confirmDialog({
      title: t('bak.restartTitle'),
      message: t('bak.restartText'),
      okLabel: t('bak.restartNow'),
      danger: true,
    });
    if (!yes) return;
    setBusy('restart');
    try {
      if (await waitForRestart(await restartServer())) {
        location.reload();
        return; // still busy until the page is gone
      }
      toast(t('bak.restartSlow'), 'error', 10_000);
    } catch (err) {
      toast(t('bak.restartFail', { error: errorMessage(err) }), 'error', 6000);
    }
    setBusy(null);
  };

  const cancelPending = () => {
    setBusy('cancel');
    cancelRestore()
      .then((cancelled) => {
        setState((s) => (s ? { ...s, pending: null } : s));
        toast(t(cancelled ? 'bak.pendingCancelled' : 'bak.pendingNothing'), 'success');
      })
      .catch((err) => toast(t('bak.cancelFail', { error: errorMessage(err) }), 'error', 6000))
      .finally(() => setBusy(null));
  };

  return (
    <BackupsView
      state={state}
      running={running}
      busy={busy}
      tests={tests}
      passphrase={passphrase}
      onPassphrase={setPassphrase}
      onRun={run}
      onTest={test}
      onDownload={download}
      onRestore={(f) => void restore(f)}
      onRestoreFile={(f) => void restoreFile(f)}
      onCancelPending={cancelPending}
      onRestart={() => void restart()}
      onSave={save}
    />
  );
}
