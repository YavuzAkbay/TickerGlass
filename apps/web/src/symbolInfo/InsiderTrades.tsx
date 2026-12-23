import { useState } from 'react';
import { useIsAdmin } from '../auth/access';
import { useT } from '../i18n';
import type { InsiderTrade } from '../api/insiders';
import { fmtCompact, fmtPrice } from '../sidebar/format';
import { insidersCache, symbolKey } from './api';
import { fmtEventDate } from './helpers';
import { useCachedFetch } from './hooks';
import {
  codeLabel,
  filterTrades,
  hasActivity,
  isOpenMarket,
  netDirection,
  tradeValue,
} from './insidersModel';
import { Empty, ErrorLine, Skeleton } from './parts';
import { Section } from './Section';

interface Props {
  /** The symbol to show; null while the selection is still settling. */
  symbol: string | null;
}

/** Rows shown before "Show all". */
const ROWS = 8;

const money = (v: number | null): string => (v === null ? '—' : `$${fmtCompact(Math.abs(v))}`);

/** Form 4 insider trades from SEC EDGAR: 90-day summary, then the filings' transactions. */
export function InsiderTrades({ symbol }: Props) {
  const t = useT();
  return (
    <Section id="insiders" title={t('si.insiders')} testId="si-insiders">
      <InsidersBody symbol={symbol ? symbolKey(symbol) : null} />
    </Section>
  );
}

function InsidersBody({ symbol }: { symbol: string | null }) {
  const t = useT();
  const admin = useIsAdmin();
  const res = useCachedFetch(insidersCache, symbol);
  const [openOnly, setOpenOnly] = useState(true);
  const [all, setAll] = useState(false);
  // Only a filter the user changed replays the entrance of the table.
  const [picked, setPicked] = useState(false);
  if (res.unsupported) return <Empty>{t('si.insidersUnsupported')}</Empty>;
  if (!symbol || res.loading) return <Skeleton lines={3} />;
  if (res.error)
    return (
      <ErrorLine message={`${t('si.insidersUnavailable')}: ${res.error}`} onRetry={res.retry} />
    );
  const data = res.data;
  if (!data) return <Skeleton lines={3} />;
  if (data.status === 'unsupported' || data.status === 'unknown')
    return <Empty>{t('si.insidersUnsupported')}</Empty>;
  if (data.status === 'not_configured')
    return (
      <div className="si-empty" data-testid="si-insiders-notconfigured">
        {t(admin ? 'si.insidersNotConfiguredAdmin' : 'si.insidersNotConfigured')}
      </div>
    );

  const trades = filterTrades(data.trades ?? [], openOnly);
  const shown = all ? trades : trades.slice(0, ROWS);
  const s = data.summary;
  return (
    <div className="si-ins io-enter" data-testid="si-insiders-body">
      {s && hasActivity(s) ? (
        <div className="si-ins-summary rs-num" data-testid="si-insiders-summary">
          <span className={`si-seg-text ${netDirection(s)}`}>
            {t(s.net_value < 0 ? 'si.insidersNetSell' : 'si.insidersNetBuy', {
              value: money(s.net_value),
              days: s.days,
            })}
          </span>
          <span className="si-when">{' · '}</span>
          <span className="si-when si-seg-text">
            {t('si.insidersCounts', {
              buyers: t(s.buyers === 1 ? 'si.insidersBuyers.one' : 'si.insidersBuyers.other', {
                n: s.buyers,
              }),
              sellers: t(
                (s.sellers ?? 0) === 1 ? 'si.insidersSellers.one' : 'si.insidersSellers.other',
                { n: s.sellers ?? 0 },
              ),
            })}
          </span>
        </div>
      ) : (
        <div className="si-empty" data-testid="si-insiders-quiet">
          {t('si.insidersQuiet', { days: s?.days ?? 90 })}
        </div>
      )}
      <div className="si-ins-tools">
        <button
          type="button"
          className="si-ins-chip"
          aria-pressed={openOnly}
          data-testid="si-insiders-filter"
          onClick={() => {
            setOpenOnly((v) => !v);
            setPicked(true);
          }}
        >
          {t('si.insidersOpenOnly')}
        </button>
        {data.stale ? (
          <span className="si-when" data-testid="si-insiders-stale">
            {t('si.insidersStale')}
          </span>
        ) : null}
      </div>
      {trades.length === 0 ? (
        <Empty>{t('si.insidersEmpty')}</Empty>
      ) : (
        <>
          <table
            key={String(openOnly)}
            className={`si-ins-table${picked ? ' io-enter' : ''}`}
            data-testid="si-insiders-table"
            aria-label={t('si.insidersTable')}
          >
            <thead>
              <tr>
                <th>{t('si.insidersDate')}</th>
                <th>{t('si.insidersInsider')}</th>
                <th>{t('si.insidersType')}</th>
                <th className="num">{t('si.insidersShares')}</th>
                <th className="num">{t('si.insidersValue')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => (
                <TradeRow key={`${r.accession}-${i}`} row={r} extra={i >= ROWS} />
              ))}
            </tbody>
          </table>
          {trades.length > ROWS ? (
            <button type="button" className="si-link-btn" onClick={() => setAll((v) => !v)}>
              {all ? t('si.insidersLess') : t('si.insidersAll', { n: trades.length })}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}

function TradeRow({ row, extra }: { row: InsiderTrade; extra: boolean }) {
  const t = useT();
  const value = tradeValue(row);
  const tone = !isOpenMarket(row) ? '' : row.acquired ? 'up' : 'down';
  const sub = [
    row.role,
    row.owned_after !== null ? t('si.insidersOwns', { n: fmtCompact(row.owned_after) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <tr
      className={extra ? 'io-enter' : undefined}
      data-testid="si-insiders-row"
      data-code={row.code}
    >
      <td className="rs-num si-ins-date">{fmtEventDate(row.t)}</td>
      <td className="si-ins-who">
        <span className="si-ins-owner" title={row.owner}>
          {row.owner}
        </span>
        {sub ? (
          <span className="si-sub si-ins-sub" title={sub}>
            {sub}
          </span>
        ) : null}
      </td>
      <td className={tone}>
        {row.url ? (
          <a
            href={row.url}
            target="_blank"
            rel="noopener noreferrer"
            className="si-ins-link"
            title={t('si.insidersFiling')}
            aria-label={`${codeLabel(row)}: ${t('si.insidersFiling')} (${t('si.opensNewTab')})`}
          >
            {codeLabel(row)}
          </a>
        ) : (
          codeLabel(row)
        )}
      </td>
      <td className="num rs-num">
        {fmtCompact(row.shares)}
        {row.price !== null ? <span className="si-sub">@ {fmtPrice(row.price)}</span> : null}
      </td>
      <td className="num rs-num">{money(value)}</td>
    </tr>
  );
}
