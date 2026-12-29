import { ChartLine, Copy, FolderInput, Plus, Trash2, X } from 'lucide-react';
import { isExpressionSymbol } from '@tickerglass/engine';
import { useState, type ReactNode } from 'react';
import { commands } from '../../commands/registry';
import { useLiveQuote } from '../../quotes/hooks';
import { useT } from '../../i18n';
import { useSparkline } from '../../quotes/sparklines';
import type { LiveQuote } from '../../quotes/types';
import {
  changeClass,
  changeClassPair,
  fmtAuto,
  fmtCap,
  fmtCompact,
  fmtMultiple,
  fmtPrice,
  fmtSigned,
  isNum,
} from '../../sidebar/format';
import { flagLabel } from '../../sidebar/watchlist/rowMenu';
import { openContextMenu } from '../../ui/ContextMenu';
import { Gauge } from '../../ui/Gauge';
import { IconButton } from '../../ui/IconButton';
import { LineChart } from '../../ui/LineChart';
import { Segmented } from '../../ui/Segmented';
import { useBackLayer } from '../../ui/useBackLayer';
import { useIsMobile } from '../../ui/useMediaQuery';
import { useSwipeDown } from '../../ui/useSwipeDown';
import { toast } from '../../ui/Toast';
import { SymbolInfo } from '../../symbolInfo/SymbolInfo';
import { SymbolJumps } from '../../symbolInfo/SymbolJumps';
import { moveWithReport } from '../actions';
import { isFlagRef, sortedLists, type SymbolMeta } from '../model';
import { useWatchlistStore } from '../store';
import { FLAG_COLORS, type FlagColor, type ListRef } from '../types';
import { useSymbolMeta } from './symbolMeta';
import { dayBounds, relativeVolume, week52Bounds } from '../columns/registry';

const PERIODS = [
  { key: '1M', limit: 22 },
  { key: '3M', limit: 66 },
  { key: '6M', limit: 132 },
  { key: '1Y', limit: 252 },
] as const;

interface Props {
  symbol: string | null;
  listRef: ListRef;
  /** Open the symbol in the chart and return to it. */
  onOpen: (symbol: string) => void;
  /** Deselect (phones: dismiss the bottom sheet). */
  onClose?: () => void;
}

/** Right-hand pane: the focused symbol's quote, range, trend and quick actions. */
export function PageDetail({ symbol, listRef, onOpen, onClose }: Props) {
  const t = useT();
  const q = useLiveQuote(symbol);
  const meta: SymbolMeta | null = useSymbolMeta(symbol ?? '', !!symbol);
  const flags = useWatchlistStore((s) => s.flags);
  const lists = useWatchlistStore((s) => s.lists);
  const [period, setPeriod] = useState<(typeof PERIODS)[number]['key']>('3M');
  const limit = PERIODS.find((p) => p.key === period)!.limit;
  // Phone: the pane is a sheet over the table, so Back and a swipe down on its header close it.
  const phone = useIsMobile();
  const close = () => onClose?.();
  useBackLayer(!!symbol && !!onClose, close);
  const swipe = useSwipeDown(close);

  if (!symbol)
    return (
      <div key="none" className="wlp-detail wlp-detail-none">
        <ChartLine size={30} strokeWidth={1.2} aria-hidden="true" />
        <div className="wlp-empty-title">{t('wlp.detailNoneTitle')}</div>
        <div className="wlp-empty-text">{t('wlp.detailNoneText')}</div>
      </div>
    );

  const currentFlag = flags[symbol]?.color ?? null;
  const moveMenu = (x: number, y: number) => {
    if (isFlagRef(listRef)) return;
    const entry = lists[listRef];
    if (!entry) return;
    const others = sortedLists(lists).filter((l) => l.id !== entry.id);
    openContextMenu(x, y, [
      ...others.map((l) => ({
        label: l.name,
        onSelect: () => {
          moveWithReport(entry.id, l.id, l.name, [symbol]);
        },
      })),
      ...(others.length ? [{ type: 'separator' as const }] : []),
      {
        label: 'New list…',
        icon: Plus,
        onSelect: () => commands.execute('watchlist.searchAdd'),
      },
    ]);
  };

  return (
    <div key="open" className="wlp-detail" data-testid="wlp-detail">
      <header className="wlp-detail-head" {...(phone ? swipe : {})}>
        <div className="wlp-detail-id">
          <span className="wlp-detail-symbol rs-num">{symbol}</span>
          {meta?.name ? <span className="wlp-detail-name">{meta.name}</span> : null}
          {meta?.exchange ? <span className="wlp-detail-badge">{meta.exchange}</span> : null}
        </div>
        <div className="wlp-detail-flags" role="group" aria-label={t('wlp.flagLabel')}>
          {FLAG_COLORS.map((c: FlagColor) => (
            <button
              key={c}
              type="button"
              className={`wlp-flag-dot${currentFlag === c ? ' on' : ''}`}
              style={{ background: `var(--wl-flag-${c})` }}
              aria-label={flagLabel(c)}
              aria-pressed={currentFlag === c}
              title={flagLabel(c)}
              onClick={() =>
                commands.execute('watchlist.flag', {
                  symbol,
                  color: currentFlag === c ? null : c,
                })
              }
            />
          ))}
        </div>
        {onClose ? (
          <IconButton
            icon={X}
            size={14}
            label={t('wlp.detailClose')}
            className="wlp-detail-close"
            onClick={onClose}
          />
        ) : null}
      </header>

      <div className="wlp-detail-price">
        <span className="wlp-detail-last rs-num" data-testid="wlp-detail-last">
          {q ? fmtAuto(q.last) : '—'}
        </span>
        <span
          className={`wlp-detail-chg rs-num ${changeClassPair(q?.change, 2, q?.changePercent)}`}
        >
          {q && isNum(q.change) ? fmtSigned(q.change) : ''}
          {q && isNum(q.changePercent) ? ` (${fmtSigned(q.changePercent, 2, '%')})` : ''}
        </span>
        {q?.marketState ? <span className="wlp-detail-state">{q.marketState}</span> : null}
        {q?.currency ? <span className="wlp-detail-state">{q.currency}</span> : null}
      </div>

      {q?.ext ? (
        <div className="wlp-detail-ext rs-num">
          <span className="wlp-detail-ext-label">
            {q.ext.session === 'pre' ? t('wlp.preMarket') : t('wlp.postMarket')}
          </span>
          <span className={changeClass(q.ext.changePercent, 2)}>{fmtAuto(q.ext.price)}</span>
          <span className={changeClass(q.ext.changePercent, 2)}>
            {fmtSigned(q.ext.changePercent, 2, '%')}
          </span>
        </div>
      ) : null}

      <DetailChart symbol={symbol} limit={limit} last={q?.last}>
        <Segmented
          label={t('wlp.period')}
          value={period}
          options={PERIODS.map((p) => ({ value: p.key, label: p.key }))}
          onChange={setPeriod}
        />
      </DetailChart>

      <Ranges q={q} />
      <Figures q={q} />
      <SymbolJumps symbol={symbol} onChart={onOpen} />

      <div className="wlp-detail-actions">
        <button
          type="button"
          className="io-btn"
          onClick={() =>
            navigator.clipboard.writeText(symbol).then(
              () => toast(`Copied ${symbol}`, 'success'),
              () => toast('Could not copy to clipboard', 'error'),
            )
          }
        >
          <Copy size={14} />
          {t('wlp.copySymbol')}
        </button>
        {!isFlagRef(listRef) && lists[listRef] ? (
          <button
            type="button"
            className="io-btn"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              moveMenu(r.left, r.bottom);
            }}
          >
            <FolderInput size={14} />
            {t('wlp.moveToList')}
          </button>
        ) : null}
        <button
          type="button"
          className="io-btn io-btn-danger"
          onClick={() => commands.execute('watchlist.remove', symbol)}
        >
          <Trash2 size={14} />
          {isFlagRef(listRef) ? t('wlp.removeFlag') : t('wlp.removeSymbol')}
        </button>
      </div>

      <SymbolInfo symbol={symbol} quote={q} withAlerts showRange={false} />
    </div>
  );
}

/** Daily closes of the period, with the live price as the last point. */
function DetailChart({
  symbol,
  limit,
  last,
  children,
}: {
  symbol: string;
  limit: number;
  last: number | null | undefined;
  children: ReactNode;
}) {
  const t = useT();
  const data = useSparkline(symbol, { enabled: !isExpressionSymbol(symbol), limit });
  const values = data ? [...data] : [];
  if (values.length > 1 && isNum(last) && last > 0) values[values.length - 1] = last;
  const rose = values.length > 1 && values[values.length - 1]! >= values[0]!;
  return (
    <div className="wlp-detail-trend">
      {children}
      <div className="wlp-detail-trend-body" data-testid="wlp-detail-chart">
        {values.length > 1 ? (
          <LineChart
            height={130}
            series={[{ name: t('wlx.close'), values, tone: rose ? 'up' : 'down' }]}
            // The closes come without dates: count sessions back from the latest.
            labelAt={(i) =>
              i === values.length - 1
                ? t('wlx.latest')
                : t('wlx.daysAgo', { n: values.length - 1 - i })
            }
            format={(v) => fmtPrice(v)}
            label={t('wlx.chartLabel', { symbol })}
          />
        ) : (
          <p>
            {t(data === undefined && !isExpressionSymbol(symbol) ? 'wlx.loading' : 'wlx.noChart')}
          </p>
        )}
      </div>
    </div>
  );
}

/** Where the price sits in its 52-week and day ranges. */
function Ranges({ q }: { q: LiveQuote | undefined }) {
  const t = useT();
  const row = (title: string, b: { low: number; high: number } | null) => (
    <div>
      <h4>{title}</h4>
      <Gauge
        lo={b?.low ?? 0}
        hi={b?.high ?? 1}
        value={b && isNum(q?.last) ? q.last : null}
        ends={[fmtPrice(b?.low), fmtPrice(b?.high)]}
        label={b ? `${title} ${fmtPrice(b.low)} – ${fmtPrice(b.high)}` : t('wlx.noRange')}
      />
    </div>
  );
  return (
    <div className="wlp-detail-ranges">
      {row(t('wlx.range52'), week52Bounds(q))}
      {row(t('wlx.rangeDay'), dayBounds(q))}
    </div>
  );
}

function Figures({ q }: { q: LiveQuote | undefined }) {
  const t = useT();
  const rv = relativeVolume(q);
  const figures: [string, string][] = [
    [t('wlx.marketCap'), q ? fmtCap(q.marketCap) : '—'],
    [t('wlp.volume'), q ? fmtCompact(q.volume) : '—'],
    [t('wlx.relVolume'), rv === null ? '—' : fmtMultiple(rv)],
    [t('wlp.prevClose'), fmtPrice(q?.prevClose)],
    [t('wlx.avgVolume'), q ? fmtCompact(q.averageVolume) : '—'],
    [t('si.open'), fmtPrice(q?.open)],
  ];
  return (
    <dl className="sx-stats" data-testid="wlp-detail-figures">
      {figures.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
