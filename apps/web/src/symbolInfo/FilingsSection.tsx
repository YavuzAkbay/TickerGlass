import { useState } from 'react';
import { useIsAdmin } from '../auth/access';
import { useT } from '../i18n';
import type { Filing } from '../api/filings';
import { filingsCache, symbolKey } from './api';
import { FilingAlertBell } from './FilingAlertBell';
import { fmtEventDate } from './helpers';
import { useCachedFetch, type SymbolFetch } from './hooks';
import {
  availableChips,
  filingSummary,
  filterFilings,
  groupLabel,
  safeUrl,
  type FilingChip,
} from './filingsModel';
import { Empty, ErrorLine, Skeleton } from './parts';
import { useSectionOpen } from './prefs';
import { Section } from './Section';
import type { FilingsResponse } from '../api/filings';

interface Props {
  /** The symbol to show; null while the selection is still settling. */
  symbol: string | null;
}

/** Rows shown before "Show all". */
const ROWS = 10;

const filedTime = (iso: string): number => {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isNaN(ms) ? 0 : ms / 1000;
};

/** 10-K / 10-Q / 8-K and the other SEC filings of a US-listed symbol, with a new-filing bell. */
export function FilingsSection({ symbol }: Props) {
  const t = useT();
  const key = symbol ? symbolKey(symbol) : null;
  const [open] = useSectionOpen('filings');
  // Fetched here (not in the body) so the header's bell knows whether the symbol is covered.
  const res = useCachedFetch(filingsCache, key, open);
  const bell = open && key && res.data?.status === 'ok' ? <FilingAlertBell symbol={key} /> : null;
  return (
    <Section id="filings" title={t('si.filings')} testId="si-filings" actions={bell}>
      <FilingsBody symbol={key} res={res} />
    </Section>
  );
}

/** Exported for tests. */
export function FilingsBody({
  symbol,
  res,
}: {
  symbol: string | null;
  res: SymbolFetch<FilingsResponse>;
}) {
  const t = useT();
  const admin = useIsAdmin();
  const [chip, setChip] = useState<FilingChip>('all');
  const [all, setAll] = useState(false);
  // Only a group the user picked replays the entrance of the table.
  const [picked, setPicked] = useState(false);
  if (res.unsupported) return <Empty>{t('si.filingsUnsupported')}</Empty>;
  if (!symbol || res.loading) return <Skeleton lines={3} />;
  if (res.error)
    return (
      <ErrorLine message={`${t('si.filingsUnavailable')}: ${res.error}`} onRetry={res.retry} />
    );
  const data = res.data;
  if (!data) return <Skeleton lines={3} />;
  if (data.status === 'unsupported' || data.status === 'unknown')
    return <Empty>{t('si.filingsUnsupported')}</Empty>;
  if (data.status === 'not_configured')
    return (
      <div className="si-empty" data-testid="si-filings-notconfigured">
        {t(admin ? 'si.filingsNotConfiguredAdmin' : 'si.filingsNotConfigured')}
      </div>
    );

  const list = data.filings ?? [];
  const chips = availableChips(list);
  const active: FilingChip = chips.includes(chip) ? chip : 'all';
  const rows = filterFilings(list, active);
  const shown = all ? rows : rows.slice(0, ROWS);
  return (
    <div className="si-ins si-fil io-enter" data-testid="si-filings-body">
      {chips.length > 1 || data.stale ? (
        <div className="si-ins-tools">
          {chips.length > 1 ? (
            <div
              className="si-fil-chips"
              role="group"
              aria-label={t('si.filingsGroups')}
              data-testid="si-filings-chips"
            >
              {chips.map((c) => (
                <button
                  key={c}
                  type="button"
                  className="si-ins-chip"
                  aria-pressed={c === active}
                  data-chip={c}
                  onClick={() => {
                    setChip(c);
                    setAll(false);
                    setPicked(true);
                  }}
                >
                  {groupLabel(c)}
                </button>
              ))}
            </div>
          ) : null}
          {data.stale ? (
            <span className="si-when" data-testid="si-filings-stale">
              {t('si.filingsStale')}
            </span>
          ) : null}
        </div>
      ) : null}
      {rows.length === 0 ? (
        <Empty>{t('si.filingsEmpty')}</Empty>
      ) : (
        <>
          <table
            key={active}
            className={`si-ins-table si-fil-table${picked ? ' io-enter' : ''}`}
            data-testid="si-filings-table"
            aria-label={t('si.filingsTable')}
          >
            <thead>
              <tr>
                <th>{t('si.filingsDate')}</th>
                <th>{t('si.filingsForm')}</th>
                <th>{t('si.filingsWhat')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((f, i) => (
                <FilingRow key={f.accession} row={f} extra={i >= ROWS} />
              ))}
            </tbody>
          </table>
          {rows.length > ROWS ? (
            <button type="button" className="si-link-btn" onClick={() => setAll((v) => !v)}>
              {all ? t('si.filingsLess') : t('si.filingsAll', { n: rows.length })}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}

function FilingRow({ row, extra }: { row: Filing; extra: boolean }) {
  const t = useT();
  const doc = safeUrl(row.doc_url);
  const index = safeUrl(row.url);
  const what = filingSummary(row);
  const main = doc ?? index;
  const newTab = t('si.opensNewTab');
  return (
    <tr
      className={extra ? 'io-enter' : undefined}
      data-testid="si-filings-row"
      data-form={row.form}
      data-group={row.group}
    >
      <td className="rs-num si-ins-date">{fmtEventDate(filedTime(row.filed))}</td>
      <td className="si-fil-form">
        {main ? (
          <a
            href={main}
            target="_blank"
            rel="noopener noreferrer"
            className="si-ins-link"
            aria-label={`${t(doc ? 'si.filingsDoc' : 'si.filingsIndex', { form: row.form })} (${newTab})`}
          >
            {row.form}
          </a>
        ) : (
          row.form
        )}
      </td>
      <td className="si-ins-who si-fil-what">
        <span className="si-ins-owner" title={what || undefined}>
          {what || '—'}
        </span>
        {doc && index ? (
          <a
            href={index}
            target="_blank"
            rel="noopener noreferrer"
            className="si-ins-link si-sub si-ins-sub"
            aria-label={`${t('si.filingsIndex', { form: row.form })} (${newTab})`}
          >
            {t('si.filingsIndexShort')}
          </a>
        ) : null}
      </td>
    </tr>
  );
}
