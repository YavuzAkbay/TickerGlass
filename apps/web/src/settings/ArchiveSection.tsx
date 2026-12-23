import { Archive, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorMessage } from '../api/client';
import { fetchArchive, saveArchive, type ArchiveStatus } from '../api/server';
import { useT } from '../i18n';
import { formatBarTime } from '../localdata/model';
import { ErrorBox } from '../ui/ErrorBox';
import { Reveal } from '../ui/Reveal';
import { Skeleton } from '../ui/Skeleton';
import { toast } from '../ui/Toast';
import {
  deleteArchiveFlow,
  formatCount,
  groupSeries,
  limitOptions,
  type ArchiveGroup,
  type Translate,
} from './archiveModel';
import { ActionRow, Group, Lead, Meter } from './serverUi';
import { StatusRow } from './StatusRow';

/** How often the status is read again while cached bars are being copied in. */
const COPY_POLL_MS = 1500;

/** Settings → Server, admins: the local history archive, its settings and deleting from it. */
export function ArchiveSection() {
  const t = useT();
  const [status, setStatus] = useState<ArchiveStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    fetchArchive().then(
      (s) => {
        setStatus(s);
        setError(null);
      },
      (err: unknown) => setError(errorMessage(err)),
    );

  useEffect(() => {
    void load();
  }, []);

  const copying = status?.copying === true;
  useEffect(() => {
    if (!copying) return;
    const timer = setInterval(() => void load(), COPY_POLL_MS);
    return () => clearInterval(timer);
  }, [copying]);

  const save = async (change: { enabled?: boolean; maxRows?: number }) => {
    setBusy(true);
    try {
      setStatus(await saveArchive(change));
    } catch (err) {
      toast(t('arch.saveFail', { error: errorMessage(err) }), 'error', 6000);
      await load();
    }
    setBusy(false);
  };

  const remove = async (group: ArchiveGroup | null) => {
    setBusy(true);
    if (await deleteArchiveFlow(t, group, status?.rows ?? 0)) await load();
    setBusy(false);
  };

  return (
    <ArchiveView
      t={t}
      status={status}
      error={error}
      busy={busy}
      onRetry={() => void load()}
      onSave={(change) => void save(change)}
      onDelete={(group) => void remove(group)}
    />
  );
}

export function ArchiveView({
  t,
  status,
  error,
  busy,
  onRetry,
  onSave,
  onDelete,
}: {
  t: Translate;
  /** null while loading. */
  status: ArchiveStatus | null;
  error: string | null;
  busy: boolean;
  onRetry: () => void;
  onSave: (change: { enabled?: boolean; maxRows?: number }) => void;
  /** null: the whole archive. */
  onDelete: (group: ArchiveGroup | null) => void;
}) {
  if (error) return <ErrorBox message={t('arch.loadFail', { error })} retry={onRetry} />;
  if (!status) return <Skeleton />;
  const { enabled, rows } = status;
  return (
    <>
      <Group>
        <Lead
          icon={Archive}
          title={t('arch.title')}
          detail={
            <>
              {t(enabled ? 'arch.intro' : 'arch.offNote')}
              {!enabled && rows > 0 ? ` ${t('arch.offStored')}` : null}
            </>
          }
        >
          <input
            type="checkbox"
            role="switch"
            className="io-switch"
            aria-label={t('arch.title')}
            checked={enabled}
            disabled={busy}
            onChange={(e) => onSave({ enabled: e.target.checked })}
          />
        </Lead>
        <Reveal open={enabled && status.copying === true}>
          <p className="srv-pad srv-hint" role="status">
            {t('arch.copying')}
          </p>
        </Reveal>
        <div className="srv-meter-row">
          <StatusRow
            label={t('arch.rows')}
            value={t('arch.rowsValue', {
              rows: formatCount(rows),
              max: formatCount(status.maxRows),
            })}
          />
          <Meter value={rows} max={status.maxRows} />
        </div>
        <Reveal open={enabled && status.full}>
          <p className="srv-pad srv-hint srv-warn">{t('arch.full')}</p>
        </Reveal>
        <ActionRow title={t('arch.limit')} hint={t('arch.limitHint')}>
          <select
            className="io-input"
            aria-label={t('arch.limit')}
            value={status.maxRows}
            disabled={busy}
            onChange={(e) => onSave({ maxRows: Number(e.target.value) })}
          >
            {limitOptions(t, status.maxRows).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </ActionRow>
        {rows === 0 && enabled && !status.copying ? (
          <p className="srv-pad srv-hint">{t('arch.empty')}</p>
        ) : null}
      </Group>
      {rows > 0 ? (
        <Group title={t('arch.stored')}>
          <ul className="srv-list srv-list-scroll" aria-label={t('arch.stored')}>
            {groupSeries(status.series).map((group) => {
              const label = t('arch.deleteOf', {
                symbol: group.symbol,
                interval: group.interval,
                source: group.source,
              });
              return (
                <li key={`${group.source} ${group.symbol} ${group.interval}`} className="srv-item">
                  <div className="srv-lead-text">
                    <span className="usr-name">
                      {group.symbol}
                      <span className="usr-tag">{group.source}</span>
                    </span>
                    <span className="srv-hint">
                      {t('arch.series', {
                        interval: group.interval,
                        bars: formatCount(group.bars),
                        from: formatBarTime(group.from, 'UTC', group.interval),
                        to: formatBarTime(group.to, 'UTC', group.interval),
                      })}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="io-icon-btn"
                    aria-label={label}
                    title={label}
                    disabled={busy}
                    onClick={() => onDelete(group)}
                  >
                    <Trash2 size={15} />
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="srv-pad">
            <button
              type="button"
              className="io-btn io-btn-danger-quiet"
              disabled={busy}
              onClick={() => onDelete(null)}
            >
              <Trash2 size={14} /> {t('arch.deleteAll')}
            </button>
          </div>
        </Group>
      ) : null}
    </>
  );
}
