/**
 * The server snapshot in the header: a quiet note only while there is something to say (an
 * update running, live-only mode, stale data) and the full status plus Refresh for the ⋯ menu.
 */
import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorMessage } from '../../api/client';
import { useIsAdmin } from '../../auth/access';
import { useT } from '../../i18n';
import type { MenuItem } from '../../ui/Menu';
import { toast } from '../../ui/Toast';
import { isRunConflict, runConflictMessage, triggerRun } from '../server/api';
import { ageOf, bannerKind, etaOf, isOutOfDate } from '../server/mode';
import type { StatusResponse } from '../server/types';

export function useSnapshotStatus(
  status: StatusResponse | null,
  /** Re-read the status (after a run was requested). */
  onRefresh: () => void,
): { note: React.ReactNode; items: MenuItem[] } {
  const t = useT();
  const admin = useIsAdmin();
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  if (!status) return { note: null, items: [] };

  const kind = bannerKind(status);
  const run = status.running;
  const age = ageOf(status.computedAt, now);
  const eta = etaOf(run?.etaS);
  const progress = run
    ? t('scr.srv.progress')
        .replace('{done}', String(run.done))
        .replace('{total}', String(run.total))
    : '';
  const etaStr = eta ? t(eta.key).replace('{n}', String(eta.n)) : '';

  let full: string;
  switch (kind) {
    case 'ready':
      full = t('scr.srv.asOf')
        .replace('{date}', status.asOf ?? '')
        .replace('{age}', age ? t(age.key).replace('{n}', String(age.n)) : '');
      break;
    case 'first_run':
      full = run ? t('scr.srv.building').replace('{progress}', progress) : t('scr.srv.noSnapshot');
      break;
    case 'disabled':
      full = t('scr.srv.disabled');
      break;
    default:
      full = t('scr.srv.unsupported').replace('{provider}', status.provider);
  }
  if (kind !== 'ready') full = `${full}. ${t('scr.srv.liveOnly')}`;

  const stale = isOutOfDate(status);
  const text =
    kind === 'ready'
      ? run
        ? t('scr.srv.updating').replace('{progress}', progress)
        : stale
          ? t('scx.outOfDate')
          : ''
      : kind === 'first_run' && run
        ? t('scr.srv.building').replace('{progress}', progress)
        : t('scx.liveOnly');

  const refresh = async () => {
    setBusy(true);
    try {
      await triggerRun('snapshot');
      toast(t('scr.srv.refreshStarted'), 'info');
    } catch (e) {
      if (isRunConflict(e)) toast(runConflictMessage(e) ?? t('scr.srv.alreadyRunning'), 'info');
      else toast(t('scr.srv.refreshFailed').replace('{error}', errorMessage(e)), 'error');
    } finally {
      setBusy(false);
      onRefresh();
    }
  };

  // Manual runs are admin-only (the API answers 403 to others).
  const canRefresh = admin && (kind === 'ready' || kind === 'first_run') && status.supported;

  return {
    note: (
      <span
        className={`scr-status${stale && !run ? ' warn' : ''}`}
        data-testid="scr-banner"
        data-kind={kind}
        role="status"
        title={run && etaStr ? `${full} (${etaStr})` : full}
      >
        {text}
      </span>
    ),
    items: [
      { type: 'header', label: full },
      ...(canRefresh
        ? [
            {
              label: t('scr.srv.refreshNow'),
              icon: RefreshCw,
              disabled: busy || !!run,
              onSelect: () => void refresh(),
            },
          ]
        : []),
      { type: 'separator' },
    ],
  };
}
