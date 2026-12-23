import { BarChart3 } from 'lucide-react';
import { useMemo } from 'react';
import { useT } from '../i18n';
import { useLiveQuotes } from '../quotes/hooks';
import { openInChart } from '../screener/page/actions';
import { failedSnapshots, retrySnapshots, useSnapshots } from '../screener/server/snapshot';
import { fmtSigned } from '../sidebar/format';
import { ErrorBox } from '../ui/ErrorBox';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Skeleton } from '../ui/Skeleton';
import {
  SECTOR_PERIODS,
  SECTOR_SYMBOLS,
  barSpan,
  maxAbs,
  sectorRows,
  signClass,
  type SectorPeriod,
} from './model';

/** The segmented 1D / 1W / 1M / YTD switch. */
export function PeriodToggle({
  value,
  onChange,
}: {
  value: SectorPeriod;
  onChange: (p: SectorPeriod) => void;
}) {
  const t = useT();
  return (
    <div className="wl-seg ov-seg" role="group" aria-label={t('ov.sectors.period')}>
      {SECTOR_PERIODS.map((p) => (
        <button
          key={p}
          type="button"
          aria-pressed={value === p}
          data-testid={`ov-period-${p}`}
          onClick={() => onChange(p)}
        >
          {t(`ov.period.${p}`)}
        </button>
      ))}
    </div>
  );
}

/** Sector performance: the 11 SPDR sector ETFs as diverging bars, best first. */
export function SectorsSection({
  period,
  onPeriod,
  server,
}: {
  period: SectorPeriod;
  onPeriod: (p: SectorPeriod) => void;
  /** The screener has a finished snapshot. */
  server: boolean;
}) {
  const t = useT();
  const snaps = useSnapshots(SECTOR_SYMBOLS, { enabled: server });
  const quotes = useLiveQuotes([...SECTOR_SYMBOLS]);
  const rows = useMemo(() => sectorRows(period, snaps, quotes), [period, snaps, quotes]);
  const scale = maxAbs(rows);
  const known = rows.some((r) => r.value !== null);
  const failed = server && !known ? failedSnapshots(SECTOR_SYMBOLS) : [];
  const loading = server && Object.keys(snaps).length === 0 && !known && failed.length === 0;

  let body;
  if (loading)
    body = (
      <div className="ov-wait ov-wait-sectors">
        <Skeleton />
      </div>
    );
  else if (failed.length > 0 && !known)
    body = (
      <ErrorBox
        className="ov-inline-error"
        message={t('ov.sectors.error')}
        retry={() => retrySnapshots(SECTOR_SYMBOLS)}
      />
    );
  else if (!known)
    body = (
      <PanelEmpty
        icon={BarChart3}
        title={t('ov.sectors.empty.title')}
        text={t('ov.sectors.empty.text')}
        testId="ov-sectors-empty"
      />
    );
  else
    body = (
      // Another period is another ranking: it replaces the list in place.
      <ul key={period} className="ov-sector-list io-enter" data-testid="ov-sectors-list">
        {rows.map((r) => {
          const span = barSpan(r.value, scale);
          return (
            <li key={r.symbol}>
              <button
                type="button"
                className="ov-sector"
                data-testid={`ov-sector-${r.symbol}`}
                onClick={() => openInChart(r.symbol)}
              >
                <span className="ov-sector-sym ov-num">{r.symbol}</span>
                <span className="ov-sector-text">{t(r.name)}</span>
                <span className="ov-track" aria-hidden="true">
                  <span
                    className={`ov-bar ${span.side}`}
                    style={
                      span.side === 'up'
                        ? { left: '50%', width: `${span.pct}%` }
                        : { right: '50%', width: `${span.pct}%` }
                    }
                  />
                </span>
                <span
                  className={`ov-sector-val ov-num ${signClass(r.value)}`}
                  data-testid={`ov-sector-val-${r.symbol}`}
                >
                  {fmtSigned(r.value, 2, '%')}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    );

  return (
    <section className="ov-card" aria-labelledby="ov-h-sectors" data-testid="ov-sectors">
      <div className="ov-card-head">
        <h2 className="ov-label" id="ov-h-sectors">
          {t('ov.sectors')}
        </h2>
        <PeriodToggle value={period} onChange={onPeriod} />
      </div>
      {body}
    </section>
  );
}
