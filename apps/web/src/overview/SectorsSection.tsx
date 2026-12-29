import { BarChart3 } from 'lucide-react';
import { useMemo } from 'react';
import { useT } from '../i18n';
import { useLiveQuotes } from '../quotes/hooks';
import { hotlistRowMenu } from '../hotlists/menu';
import { openInChart } from '../screener/page/actions';
import { failedSnapshots, retrySnapshots, useSnapshots } from '../screener/server/snapshot';
import { fmtSigned } from '../sidebar/format';
import { ErrorBox } from '../ui/ErrorBox';
import { DivergingBar } from '../ui/DivergingBar';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Segmented } from '../ui/Segmented';
import { Skeleton } from '../ui/Skeleton';
import {
  SECTOR_PERIODS,
  SECTORS,
  SECTOR_SYMBOLS,
  maxAbs,
  sectorRows,
  signClass,
  type SectorPeriod,
} from './model';

/** The 1D / 1W / 1M / YTD switch. */
export function PeriodToggle({
  value,
  onChange,
}: {
  value: SectorPeriod;
  onChange: (p: SectorPeriod) => void;
}) {
  const t = useT();
  return (
    <Segmented
      options={SECTOR_PERIODS.map((p) => ({ value: p, label: t(`ov.period.${p}`) }))}
      value={value}
      onChange={onChange}
      label={t('ov.sectors.period')}
      testId="ov-period"
    />
  );
}

/** Sector performance: the 11 SPDR sector ETFs as diverging bars, best first. Picking narrows. */
export function SectorsSection({
  period,
  server,
  picked,
  onPick,
}: {
  period: SectorPeriod;
  /** The screener has a finished snapshot. */
  server: boolean;
  picked: string | null;
  onPick: (symbol: string | null) => void;
}) {
  const t = useT();
  const snaps = useSnapshots(SECTOR_SYMBOLS, { enabled: server });
  const quotes = useLiveQuotes([...SECTOR_SYMBOLS]);
  const rows = useMemo(() => sectorRows(period, snaps, quotes), [period, snaps, quotes]);
  const scale = maxAbs(rows);
  const known = rows.some((r) => r.value !== null);
  const failed = server && !known ? failedSnapshots(SECTOR_SYMBOLS) : [];
  const loading = server && Object.keys(snaps).length === 0 && !known && failed.length === 0;
  const sector = SECTORS.find((s) => s.symbol === picked);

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
        {rows.map((r) => (
          <li key={r.symbol}>
            <button
              type="button"
              className="sx-bar ov-sector"
              data-testid={`ov-sector-${r.symbol}`}
              aria-pressed={picked === r.symbol}
              title={r.symbol}
              onClick={() => onPick(picked === r.symbol ? null : r.symbol)}
              onContextMenu={(e) => {
                e.preventDefault();
                hotlistRowMenu(r.symbol, e.clientX, e.clientY, t, openInChart);
              }}
            >
              <span>{t(r.name)}</span>
              <DivergingBar value={r.value ?? 0} max={scale} />
              <span
                className={`sx-num ${signClass(r.value)}`}
                data-testid={`ov-sector-val-${r.symbol}`}
              >
                {fmtSigned(r.value, 2, '%')}
              </span>
            </button>
          </li>
        ))}
      </ul>
    );

  return (
    <section className="sx-block" aria-labelledby="ov-h-sectors" data-testid="ov-sectors">
      <div className="sx-head">
        <h3 id="ov-h-sectors">{t('mkt.sectors')}</h3>
      </div>
      {body}
      {sector ? (
        <button
          type="button"
          className="io-btn ov-sector-open"
          data-testid="ov-sector-open"
          onClick={() => openInChart(sector.symbol)}
        >
          {t('mkt.openSector', { symbol: sector.symbol })}
        </button>
      ) : null}
      <p className="sx-hint ov-note">{t('mkt.sectorHint')}</p>
    </section>
  );
}
