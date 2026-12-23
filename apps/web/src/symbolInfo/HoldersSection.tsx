import { useState } from 'react';
import { useIsAdmin } from '../auth/access';
import { useT } from '../i18n';
import type { ClosedHolder, Holder, HoldersResponse } from '../api/holders';
import { fmtCompact } from '../sidebar/format';
import { fundamentalsCache, holdersCache, symbolKey } from './api';
import { useCachedFetch, type SymbolFetch } from './hooks';
import {
  availableChips,
  changeParts,
  filterHolders,
  fmtPct,
  fmtPeriod,
  fmtSigned,
  pctChange,
  pctOfOutstanding,
  tone,
  type HolderChip,
} from './holdersModel';
import { Empty, ErrorLine, Skeleton } from './parts';
import { useSectionOpen } from './prefs';
import { Section } from './Section';

interface Props {
  /** The symbol to show; null while the selection is still settling. */
  symbol: string | null;
}

/** Rows shown before "Show all". */
const ROWS = 10;
/** Holders the API sends per symbol (its `limit`), the largest by shares. */
const HOLDERS_SHOWN = 50;

const money = (v: number | null): string => (v === null ? '—' : `$${fmtCompact(Math.abs(v))}`);

/** 13F institutional holders of a US-listed symbol: top managers and quarter-over-quarter change. */
export function HoldersSection({ symbol }: Props) {
  const t = useT();
  const key = symbol ? symbolKey(symbol) : null;
  const [open] = useSectionOpen('holders');
  const res = useCachedFetch(holdersCache, key, open);
  return (
    <Section id="holders" title={t('si.holders')} testId="si-holders">
      <HoldersBody symbol={key} res={res} outstanding={knownOutstanding(key)} />
    </Section>
  );
}

/** Exported for tests. `outstanding` is the shares outstanding when already known. */
export function HoldersBody({
  symbol,
  res,
  outstanding,
}: {
  symbol: string | null;
  res: SymbolFetch<HoldersResponse>;
  outstanding?: number | null | undefined;
}) {
  const t = useT();
  const admin = useIsAdmin();
  const [chip, setChip] = useState<HolderChip>('all');
  const [all, setAll] = useState(false);
  // Only a filter the user picked replays the entrance of the table.
  const [picked, setPicked] = useState(false);
  if (res.unsupported) return <Empty>{t('si.holdersUnsupported')}</Empty>;
  if (!symbol || res.loading) return <Skeleton lines={3} />;
  if (res.error)
    return (
      <ErrorLine message={`${t('si.holdersUnavailable')}: ${res.error}`} onRetry={res.retry} />
    );
  const data = res.data;
  if (!data) return <Skeleton lines={3} />;
  if (data.status === 'unsupported' || data.status === 'unknown')
    return <Empty>{t('si.holdersUnsupported')}</Empty>;
  if (data.status === 'not_configured')
    return (
      <div className="si-empty" data-testid="si-holders-notconfigured">
        {t(admin ? 'si.holdersNotConfiguredAdmin' : 'si.holdersNotConfigured')}
      </div>
    );
  if (data.status === 'disabled')
    return (
      <div className="si-empty" data-testid="si-holders-disabled">
        {t(admin ? 'si.holdersDisabledAdmin' : 'si.holdersDisabled')}
      </div>
    );
  if (data.status === 'unmapped')
    return (
      <div className="si-empty" data-testid="si-holders-unmapped">
        {t('si.holdersUnmapped')}
      </div>
    );
  if (data.status === 'no_data')
    return (
      <div className="si-empty" data-testid="si-holders-nodata">
        {t('si.holdersNoData')}
      </div>
    );

  const list = data.holders ?? [];
  const closed = data.closed ?? [];
  const chips = availableChips(list, closed.length, data.summary);
  const active: HolderChip = chips.includes(chip) ? chip : 'all';
  const rows = filterHolders(list, active);
  const shown = all ? rows : rows.slice(0, ROWS);
  const shownClosed = all ? closed : closed.slice(0, ROWS);
  const count = active === 'closed' ? closed.length : rows.length;
  const select = (c: HolderChip) => {
    setChip(c);
    setAll(false);
    setPicked(true);
  };
  return (
    <div className="si-ins si-hold io-enter" data-testid="si-holders-body">
      <div className="si-hold-head">
        <span className="si-when" data-testid="si-holders-period">
          {t('si.holdersAsOf', { period: fmtPeriod(data.period) })}
        </span>
        {data.cusip_source === 'name' || data.cusip_source === 'ambiguous' ? (
          <span
            className="si-hold-approx"
            title={t(
              data.cusip_source === 'name' ? 'si.holdersApproxTip' : 'si.holdersAmbiguousTip',
            )}
            aria-label={`${t('si.holdersApprox')}: ${t(
              data.cusip_source === 'name' ? 'si.holdersApproxTip' : 'si.holdersAmbiguousTip',
            )}`}
            tabIndex={0}
            data-testid="si-holders-approx"
          >
            {t('si.holdersApprox')}
          </span>
        ) : null}
      </div>
      {data.summary ? <Summary data={data} outstanding={outstanding} /> : null}
      {chips.length > 1 ? (
        <div
          className="si-fil-chips"
          role="group"
          aria-label={t('si.holdersFilter')}
          data-testid="si-holders-chips"
        >
          {chips.map((c) => (
            <button
              key={c}
              type="button"
              className="si-ins-chip"
              aria-pressed={c === active}
              data-chip={c}
              title={t('si.holdersChipTip')}
              onClick={() => select(c)}
            >
              {t(`si.holdersChip.${c}`)}
            </button>
          ))}
        </div>
      ) : null}
      {count === 0 ? (
        <Empty>{t('si.holdersEmpty')}</Empty>
      ) : active === 'closed' ? (
        <table
          key="closed"
          className={`si-ins-table si-hold-table${picked ? ' io-enter' : ''}`}
          data-testid="si-holders-closed"
          aria-label={t('si.holdersClosedTable')}
        >
          <thead>
            <tr>
              <th scope="col">{t('si.holdersManager')}</th>
              <th scope="col" className="num">
                {t('si.holdersPrevCol')}
              </th>
            </tr>
          </thead>
          <tbody>
            {shownClosed.map((c, i) => (
              <ClosedRow key={c.cik} row={c} extra={i >= ROWS} />
            ))}
          </tbody>
        </table>
      ) : (
        <table
          key={active}
          className={`si-ins-table si-hold-table${picked ? ' io-enter' : ''}`}
          data-testid="si-holders-table"
          aria-label={t('si.holdersTable')}
        >
          <thead>
            <tr>
              <th scope="col">{t('si.holdersManager')}</th>
              <th scope="col" className="num">
                {t('si.holdersSharesCol')}
              </th>
              <th scope="col" className="num">
                {t('si.holdersChange')}
              </th>
              <th scope="col" className="num">
                {t('si.holdersValue')}
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((h, i) => (
              <HolderRow key={h.cik} row={h} extra={i >= ROWS} />
            ))}
          </tbody>
        </table>
      )}
      {count > ROWS ? (
        <button type="button" className="si-link-btn" onClick={() => setAll((v) => !v)}>
          {all ? t('si.holdersLess') : t('si.holdersAll', { n: count })}
        </button>
      ) : null}
      <p className="si-when si-hold-note" data-testid="si-holders-note">
        {t('si.holdersNote')} {t('si.holdersScope', { n: HOLDERS_SHOWN })}
      </p>
    </div>
  );
}

function Summary({
  data,
  outstanding,
}: {
  data: HoldersResponse;
  outstanding?: number | null | undefined;
}) {
  const t = useT();
  const s = data.summary!;
  // Without a previous period the backend sends zeros: no deltas then.
  const hasPrev = !!data.prev_period;
  const holdersDelta = hasPrev && s.holders_prev !== null ? s.holders - s.holders_prev : null;
  const sharesPct = hasPrev ? pctChange(s.shares, s.shares_prev) : null;
  const own = pctOfOutstanding(s.shares, outstanding);
  const holders = t(s.holders === 1 ? 'si.holdersHolders.one' : 'si.holdersHolders.other', {
    n: s.holders.toLocaleString('en-US'),
  });
  return (
    <div className="si-hold-summary rs-num" data-testid="si-holders-summary">
      <span>
        {holdersDelta === null || holdersDelta === 0 ? (
          holders
        ) : (
          <>
            {holders} <span className={tone(holdersDelta)}>({fmtSigned(holdersDelta)})</span>
          </>
        )}
      </span>
      <span className="si-when">
        {' · '}
        {sharesPct === null ? (
          t('si.holdersShares', { shares: fmtCompact(s.shares) })
        ) : (
          <>
            {t('si.holdersShares', { shares: fmtCompact(s.shares) })}{' '}
            <span
              className={tone(sharesPct)}
              title={t('si.holdersSharesTip')}
              data-testid="si-holders-shares-delta"
            >
              ({fmtPct(sharesPct)})
            </span>
          </>
        )}
        {' · '}
        <span className="si-seg-text">{t('si.holdersNew', { n: s.new })}</span>
        {' · '}
        <span className="si-seg-text">{t('si.holdersClosed', { n: s.closed })}</span>
        {own !== null ? (
          <>
            {' · '}
            <span data-testid="si-holders-own">
              {t('si.holdersOfOut', { pct: `${own.toFixed(own >= 10 ? 0 : 1)}%` })}
            </span>
          </>
        ) : null}
      </span>
    </div>
  );
}

function HolderRow({ row, extra }: { row: Holder; extra: boolean }) {
  const t = useT();
  const c = changeParts(row);
  return (
    <tr
      className={extra ? 'io-enter' : undefined}
      data-testid="si-holders-row"
      data-status={row.status}
    >
      <td className="si-ins-who">
        <span className="si-ins-owner" title={row.name}>
          {row.name}
        </span>
      </td>
      <td className="num rs-num">{fmtCompact(row.shares)}</td>
      <td className="num rs-num">
        {c.isNew ? (
          <span className="si-hold-new up">{t('si.holdersNewBadge')}</span>
        ) : (
          <span className={c.tone}>{c.delta}</span>
        )}
        {c.pct ? <span className={`si-hold-pct ${c.tone}`}> {c.pct}</span> : null}
      </td>
      <td className="num rs-num">{money(row.value)}</td>
    </tr>
  );
}

function ClosedRow({ row, extra }: { row: ClosedHolder; extra: boolean }) {
  const t = useT();
  return (
    <tr className={extra ? 'io-enter' : undefined} data-testid="si-holders-closed-row">
      <td className="si-ins-who">
        <span className="si-ins-owner" title={row.name}>
          {row.name}
        </span>
      </td>
      <td className="num rs-num down">{t('si.holdersPrev', { n: fmtCompact(row.prev_shares) })}</td>
    </tr>
  );
}

/** Shares outstanding if the fundamentals are already cached (never triggers that request). */
export const knownOutstanding = (key: string | null): number | null =>
  (key ? fundamentalsCache.peek(key)?.sharesOutstanding : null) ?? null;
