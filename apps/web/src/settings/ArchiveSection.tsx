import { Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorMessage } from '../api/client';
import { fetchArchive, type ArchiveStatus } from '../api/server';
import { Section } from '../dialogs/controls';
import { useT } from '../i18n';
import { formatBarTime } from '../localdata/model';
import {
  deleteArchiveFlow,
  formatCount,
  groupSeries,
  type ArchiveGroup,
  type Translate,
} from './archiveModel';
import { StatusRow } from './StatusRow';

/** Settings → Server, admins: the local history archive and deleting from it. */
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
      onDelete={(group) => void remove(group)}
    />
  );
}

export function ArchiveView({
  t,
  status,
  error,
  busy,
  onDelete,
}: {
  t: Translate;
  /** null while loading. */
  status: ArchiveStatus | null;
  error: string | null;
  busy: boolean;
  /** null: the whole archive. */
  onDelete: (group: ArchiveGroup | null) => void;
}) {
  if (error || !status)
    return (
      <Section title={t('arch.title')}>
        <p className="dlg-note">{error ? t('arch.loadFail', { error }) : '…'}</p>
      </Section>
    );
  const { enabled, rows } = status;
  return (
    <Section title={t('arch.title')}>
      <StatusRow label={t('arch.status')} value={t(enabled ? 'arch.on' : 'arch.off')} />
      <StatusRow
        label={t('arch.rows')}
        value={t('arch.rowsValue', { rows: formatCount(rows), max: formatCount(status.maxRows) })}
      />
      <p className="dlg-note">
        {t(enabled ? 'arch.intro' : 'arch.offNote')}
        {!enabled && rows > 0 ? ` ${t('arch.offStored')}` : null}
      </p>
      {enabled && status.full ? <p className="dlg-note srv-warn">{t('arch.full')}</p> : null}
      {rows === 0 ? (
        enabled ? (
          <p className="dlg-note">{t('arch.empty')}</p>
        ) : null
      ) : (
        <>
          <ul className="usr-list arch-list" aria-label={t('arch.title')}>
            {groupSeries(status.series).map((group) => {
              const label = t('arch.deleteOf', {
                symbol: group.symbol,
                interval: group.interval,
                source: group.source,
              });
              return (
                <li key={`${group.source} ${group.symbol} ${group.interval}`} className="usr-row">
                  <div className="usr-main">
                    <span className="usr-name">
                      {group.symbol}
                      <span className="usr-tag">{group.source}</span>
                    </span>
                    <span className="usr-sub">
                      {t('arch.series', {
                        interval: group.interval,
                        bars: formatCount(group.bars),
                        from: formatBarTime(group.from, 'UTC', group.interval),
                        to: formatBarTime(group.to, 'UTC', group.interval),
                      })}
                    </span>
                  </div>
                  <div className="usr-buttons">
                    <button
                      type="button"
                      className="io-btn"
                      aria-label={label}
                      title={label}
                      disabled={busy}
                      onClick={() => onDelete(group)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="srv-actions">
            <button type="button" className="io-btn" disabled={busy} onClick={() => onDelete(null)}>
              <Trash2 size={14} /> {t('arch.deleteAll')}
            </button>
          </div>
        </>
      )}
    </Section>
  );
}
