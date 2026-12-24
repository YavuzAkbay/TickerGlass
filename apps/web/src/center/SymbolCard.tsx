import { isExpressionSymbol } from '@tickerglass/engine';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from 'zustand';
import type { ChartSession } from '../chart/session';
import { commands } from '../commands/registry';
import { useT } from '../i18n';
import { eventsPath, EVENTS_TTL_MS, type EventsResponse } from '../events/api';
import { fmtQty } from '../portfolio/fmt';
import { usePortfolio } from '../portfolio/store';
import { toLedgerUnit } from '../portfolio/subunit';
import { useHolding } from '../portfolio/useHolding';
import { useLiveQuote } from '../quotes/hooks';
import type { LiveQuote } from '../quotes/types';
import type { SymbolMeta } from '../api/types';
import {
  changeClassPair,
  priceDecimals,
  fmtCompact,
  fmtPrice,
  fmtSigned,
  isNum,
} from '../sidebar/format';
import { useApi, useChartTick, useNow } from '../sidebar/hooks';
import { earningsStat } from '../sidebar/panels/Details';
import { setActiveChart } from '../store/chart';
import { useUiStore } from '../store/ui';
import { StatisticCard } from '../statistics/StatisticCard';
import { isStatsSymbol } from '../statistics/symbol';
import { useIsMobile } from '../ui/useMediaQuery';
import { SessionClock } from './SessionClock';
import './symbolCard.css';

const TEN_MIN = 10 * 60 * 1000;

/** Glass card at the top-left of a chart: symbol, price, change, market state and the day's range. */
export function SymbolCard({ session }: { session: ChartSession }) {
  const symbol = useStore(session.view, (s) => s.symbol);
  const slot = session.chart.getLegendSlot('main', 'header');
  if (!slot) return null;
  return createPortal(
    isStatsSymbol(symbol) && !isExpressionSymbol(symbol) ? (
      <StatisticCard key={symbol} session={session} symbol={symbol} />
    ) : (
      <Card key={symbol} session={session} symbol={symbol} expr={isExpressionSymbol(symbol)} />
    ),
    slot,
  );
}

type MarketState = 'open' | 'extended' | 'closed' | null;

function marketState(q: LiveQuote | undefined): MarketState {
  const s = q?.marketState?.toUpperCase();
  if (!s) return null;
  if (s === 'REGULAR') return 'open';
  if (s.startsWith('PRE') || s.startsWith('POST')) return 'extended';
  return 'closed';
}

const STATE_LABEL: Record<Exclude<MarketState, null>, string> = {
  open: 'Market open',
  extended: 'Extended hours',
  closed: 'Market closed',
};

/** Low-to-high bar of the day with a tick at the last price. */
function DayRange({ low, high, last, d }: { low: number; high: number; last: number; d: number }) {
  const t = useT();
  const span = high - low;
  const pos = span > 0 ? Math.min(1, Math.max(0, (last - low) / span)) : 0.5;
  return (
    <span
      className="sc-range"
      role="img"
      aria-label={`${t('symbolHeader.range')} ${fmtPrice(low, d)} to ${fmtPrice(high, d)}`}
    >
      <span className="sc-range-num">{fmtPrice(low, d)}</span>
      <span className="sc-range-track">
        <span className="sc-range-tick" style={{ left: `${pos * 100}%` }} />
      </span>
      <span className="sc-range-num">{fmtPrice(high, d)}</span>
    </span>
  );
}

function Card({ session, symbol, expr }: { session: ChartSession; symbol: string; expr: boolean }) {
  const t = useT();
  const enc = encodeURIComponent(symbol);
  const meta = useApi<SymbolMeta>(expr ? null : `/symbols/${enc}`, TEN_MIN);
  const events = useApi<EventsResponse>(expr ? null : eventsPath(symbol), EVENTS_TTL_MS);
  const q = useLiveQuote(expr ? null : symbol);
  const now = useNow();
  const d = priceDecimals(meta.data, q?.last);
  const cls = changeClassPair(q?.change, d, q?.changePercent);
  const glyph = cls === 'up' ? '▲' : cls === 'down' ? '▼' : '';
  const abs = isNum(q?.change) ? fmtSigned(q.change, d) : null;
  const pct = isNum(q?.changePercent) ? fmtSigned(q.changePercent, 2, '%') : null;
  const earn = events.data ? earningsStat(events.data, {}, now) : null;
  const nextEarn = earn && earn.label === 'Next earnings' && earn.value !== '—' ? earn.value : null;
  const name = meta.data?.name;
  const state = marketState(q);
  const source = meta.data?.exchangeName ?? meta.data?.exchange;
  const held = useHolding(expr ? null : symbol);
  const heldLast = held ? toLedgerUnit(q?.last ?? null, q?.currency, held.currency) : null;
  const heldPct =
    held && heldLast !== null && held.avgCost > 0 ? (heldLast / held.avgCost - 1) * 100 : null;
  const focus = () => setActiveChart(session.id);
  // Dismissed cards collapse to a ticker pill until it is clicked again (Settings > Legend persistence).
  const quoteCard = useStore(session.view, (s) => s.statusLine.quoteCard);
  const setQuoteCard = (v: boolean) =>
    session.view.getState().set({
      statusLine: { ...session.view.getState().statusLine, quoteCard: v },
    });
  // Phones show one price line and the bar values; a tap on the chevron opens the rest.
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const compact = mobile && !open;

  if (!quoteCard) {
    return (
      <button
        type="button"
        className="sc-closed"
        aria-label={t('symbolHeader.show')}
        title={t('symbolHeader.show')}
        onClick={() => setQuoteCard(true)}
      >
        {symbol}
      </button>
    );
  }

  const toggle = mobile ? (
    <button
      type="button"
      className="sc-toggle"
      aria-expanded={open}
      aria-label={open ? 'Hide details' : 'Show details'}
      onClick={() => setOpen((o) => !o)}
    >
      {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
    </button>
  ) : null;

  const last =
    q && isNum(q.last) ? (
      <>
        {/* Re-mounted per tick so the flash replays. */}
        <span
          key={q.flash?.target === 'last' ? q.flash.seq : 0}
          className={`sh-last${q.flash?.target === 'last' ? (q.flash.dir > 0 ? ' flash-up' : ' flash-down') : ''}`}
        >
          {fmtPrice(q.last, d)}
        </span>
        {abs !== null ? (
          <span className={`sh-change ${cls}`}>
            {glyph ? <span aria-hidden>{glyph}</span> : null}{' '}
            {compact && pct ? pct : `${abs}${pct ? ` (${pct})` : ''}`}
          </span>
        ) : null}
      </>
    ) : null;

  return (
    <div
      className={`sc-card${compact ? ' compact' : ''}`}
      role="group"
      aria-label={t('symbolHeader.label')}
    >
      <div className="sc-top">
        <button
          type="button"
          className="sh-symbol"
          aria-label={t('symbolHeader.search', { symbol })}
          data-tip={t('topbar.symbolSearch')}
          data-tip-side="bottom"
          onClick={() => {
            focus();
            commands.execute('chart.symbolSearch');
          }}
        >
          {symbol}
        </button>
        {state ? (
          <span
            className={`sc-dot ${state}`}
            role="img"
            aria-label={STATE_LABEL[state]}
            title={STATE_LABEL[state]}
          />
        ) : null}
        {compact ? last : null}
        {name && !compact ? (
          <button
            type="button"
            className="sh-name"
            aria-label={t('symbolHeader.openDetails', { symbol })}
            onClick={() => {
              focus();
              useUiStore.getState().openInspector('symbol');
            }}
          >
            {name}
          </button>
        ) : null}
        {compact ? null : <SessionClock session={session} />}
        <button
          type="button"
          className="sc-close"
          aria-label={t('symbolHeader.hide')}
          title={t('symbolHeader.hide')}
          onClick={() => setQuoteCard(false)}
        >
          <X size={14} />
        </button>
        {toggle}
      </div>
      {compact ? null : (
        <>
          <div className="sc-price">
            {last}
            {q && isNum(q.dayLow) && isNum(q.dayHigh) && isNum(q.last) ? (
              <DayRange low={q.dayLow} high={q.dayHigh} last={q.last} d={d} />
            ) : null}
          </div>
          <div className="sc-stats">
            {q && isNum(q.volume) ? (
              <Stat label={t('symbolHeader.volume')} value={fmtCompact(q.volume)} />
            ) : null}
            {nextEarn ? <Stat label={t('symbolHeader.earnings')} value={nextEarn} /> : null}
            {held ? (
              <button
                type="button"
                className={`sc-hold${heldPct === null ? '' : heldPct > 0 ? ' up' : heldPct < 0 ? ' down' : ''}`}
                title={`In your portfolio: ${fmtQty(held.quantity)} shares, average cost ${held.avgCost.toPrecision(6)} ${held.currency}`}
                onClick={() => {
                  usePortfolio.getState().set({ tab: 'holdings' });
                  useUiStore.getState().showNav('portfolio');
                }}
              >
                {fmtQty(held.quantity)} sh
                {heldPct === null ? '' : ` · ${heldPct > 0 ? '+' : ''}${heldPct.toFixed(1)}%`}
              </button>
            ) : null}
            {source ? (
              <span className="sc-source" title="Exchange / data source">
                {source}
              </span>
            ) : null}
          </div>
        </>
      )}
      <BarRow session={session} decimals={expr ? null : d} />
    </div>
  );
}

/**
 * The bar under the crosshair (the last bar otherwise): open, high, low, close and the
 * change from the previous close. Replaces the engine's legend line under the card and
 * follows the same status line settings (Settings > Legend). `decimals` null (calculations
 * have no quote to take them from) uses the chart's own.
 */
function BarRow({ session, decimals }: { session: ChartSession; decimals: number | null }) {
  const { chart } = session;
  const lg = useStore(session.view, (s) => s.statusLine);
  const interval = useStore(session.view, (s) => s.interval);
  const cross = useStore(session.info, (s) => s.crosshair?.index ?? null);
  // Re-read on new and updated bars.
  useChartTick(chart, ['barUpdate', 'dataLoaded']);
  const idx = cross ?? chart.store.length - 1;
  const bar = idx >= 0 ? chart.store.bar(idx) : null;
  const prev = idx > 0 ? chart.store.bar(idx - 1) : null;
  if (!bar || (!lg.ohlc && !lg.barChange)) return null;
  const d = decimals ?? chart.symbolDecimals;
  const dir = bar.close >= bar.open ? 'up' : 'down';
  const change = prev ? bar.close - prev.close : null;
  return (
    <div className={`sc-bar ${dir}`} aria-label="Bar values">
      <span className="sc-bar-interval">{interval}</span>
      {lg.ohlc
        ? (
            [
              ['O', bar.open],
              ['H', bar.high],
              ['L', bar.low],
              ['C', bar.close],
            ] as const
          ).map(([k, v]) => (
            <span key={k} className="sc-bar-item">
              <span className="sc-bar-label">{k}</span>
              <span className="sc-bar-value">{fmtPrice(v, d)}</span>
            </span>
          ))
        : null}
      {lg.barChange && change !== null && prev ? (
        <span className="sc-bar-value">
          {fmtSigned(change, d)} ({fmtSigned((change / prev.close) * 100, 2, '%')})
        </span>
      ) : null}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <span className="sh-stat">
      <span className="sh-stat-label">{label}</span>
      <span className="sh-stat-value">{value}</span>
    </span>
  );
}
