import { memo, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useT } from '../../i18n';
import { summarize, type ListSummary } from '../../quotes/summary';
import { changeClass, fmtAuto, fmtSigned } from '../../sidebar/format';
import { useWidth } from '../../ui/useWidth';
import '../../ui/section.css';
import { peekSymbolMeta } from '../page/symbolMeta';
import { bestFirst, holdOrder, layoutDayChart, shortSymbol, type DayColumn } from './layout';
import { useDayChartPrefs } from './prefs';
import { useSampledQuotes } from './useSampledQuotes';
import './daychart.css';

const HEIGHT = 140;
const TIP_W = 180;

interface Props {
  symbols: readonly string[];
  selected: string | null;
  onSelect: (symbol: string) => void;
}

/** Today's change of every symbol of the list, one column each, best first. */
export const DayChart = memo(function DayChart(props: Props) {
  const shown = useDayChartPrefs((s) => s.shown);
  // Hidden it must not keep sampling.
  return shown && props.symbols.length ? <Body {...props} /> : null;
});

function Body({ symbols, selected, onSelect }: Props) {
  const t = useT();
  const quotes = useSampledQuotes(symbols);
  const summary = useMemo(() => summarize([...symbols], quotes), [symbols, quotes]);
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  /** The order kept while the pointer or the keyboard is on the chart. */
  const [held, setHeld] = useState<string[] | null>(null);
  const svg = useRef<SVGSVGElement>(null);

  const order = useMemo(
    () =>
      holdOrder(
        held,
        bestFirst(symbols, (s) => quotes[s]?.changePercent),
      ),
    [held, symbols, quotes],
  );
  const bars = useMemo(
    () =>
      order.map((symbol) => {
        const value = quotes[symbol]!.changePercent!;
        return { symbol, value, label: shortSymbol(symbol), text: fmtSigned(value, 2, '%') };
      }),
    [order, quotes],
  );
  const layout = useMemo(
    () =>
      layoutDayChart({
        values: bars.map((b) => b.value),
        labelChars: Math.max(0, ...bars.map((b) => b.label.length)),
        valueChars: Math.max(0, ...bars.map((b) => b.text.length)),
        width,
        height: HEIGHT,
      }),
    [bars, width],
  );

  const has = (s: string | null) => !!s && order.includes(s);
  // One tab stop for the whole chart.
  const tabStop = has(cursor) ? cursor : has(selected) ? selected : order[0];
  const hold = () => setHeld((h) => h ?? order);
  const release = () => setHeld(null);

  const onKeyDown = (e: KeyboardEvent, at: number) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      onSelect(bars[at]!.symbol);
      return;
    }
    const to =
      e.key === 'ArrowRight'
        ? at + 1
        : e.key === 'ArrowLeft'
          ? at - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? bars.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    e.stopPropagation();
    const next = bars[Math.max(0, Math.min(bars.length - 1, to))]!.symbol;
    setCursor(next);
    svg.current?.querySelector<SVGGElement>(`[data-symbol="${CSS.escape(next)}"]`)?.focus();
  };

  const tipAt = hover ? order.indexOf(hover) : -1;
  const tip = tipAt >= 0 ? bars[tipAt]! : null;
  const tipName = tip ? peekSymbolMeta(tip.symbol)?.name : undefined;
  const last = tip ? quotes[tip.symbol]?.last : undefined;

  return (
    <section className="wlx-day" aria-label={t('wlx.dayTitle')}>
      <Breadth s={summary} />
      <div
        ref={ref}
        className="wlx-plot"
        style={{ height: HEIGHT }}
        data-testid="wlx-daychart"
        onPointerEnter={hold}
        onPointerLeave={() => {
          setHover(null);
          release();
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) release();
        }}
      >
        {bars.length && width > 0 ? (
          <svg ref={svg} width={width} height={HEIGHT} role="group" aria-label={t('wlx.dayLabel')}>
            <line className="wlx-zero" x1={0} x2={width} y1={layout.zero} y2={layout.zero} />
            {bars.map((b, i) => {
              const c = layout.columns[i]!;
              const mid = c.x + c.width / 2;
              const up = b.value >= 0;
              return (
                <g
                  key={b.symbol}
                  className="wlx-col"
                  role="button"
                  tabIndex={b.symbol === tabStop ? 0 : -1}
                  aria-label={`${b.symbol} ${b.text}`}
                  aria-pressed={b.symbol === selected}
                  data-symbol={b.symbol}
                  data-dir={b.value > 0 ? 'up' : b.value < 0 ? 'down' : undefined}
                  data-clamped={c.clamped || undefined}
                  onClick={() => onSelect(b.symbol)}
                  onPointerEnter={() => setHover(b.symbol)}
                  onFocus={() => {
                    hold();
                    setHover(b.symbol);
                  }}
                  onBlur={() => setHover(null)}
                  onKeyDown={(e) => onKeyDown(e, i)}
                >
                  <rect className="wlx-hit" x={c.x} y={0} width={layout.pitch} height={HEIGHT} />
                  <Bar c={c} up={up} />
                  {layout.showLabels ? (
                    <text
                      className="wlx-ticker"
                      x={mid}
                      y={up ? layout.zero + 12 : layout.zero - 4}
                      textAnchor="middle"
                    >
                      {b.label}
                    </text>
                  ) : null}
                  {layout.showValues ? (
                    <text
                      className="wlx-value"
                      x={mid}
                      y={up ? c.y - 4 : c.y + c.height + 12}
                      textAnchor="middle"
                    >
                      {b.text}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </svg>
        ) : bars.length ? null : (
          <span className="wlx-wait">{t('wlx.waiting')}</span>
        )}
        {tip ? (
          <div
            className="sx-tip"
            role="tooltip"
            style={{
              // Beside the column, so it does not cover what it describes.
              left: Math.max(0, Math.min(width - TIP_W, layout.columns[tipAt]!.x + layout.pitch)),
              width: TIP_W,
            }}
          >
            <b>{tip.symbol}</b>
            {tipName ? <span>{tipName}</span> : null}
            <span>
              {t('wlx.price')} <em>{fmtAuto(last)}</em>
            </span>
            <span>
              {t('wlx.today')} <em>{tip.text}</em>
            </span>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** One column; a cut-short one has a break near its end. */
function Bar({ c, up }: { c: DayColumn; up: boolean }) {
  const cut = up ? c.y + 6 : c.y + c.height - 8;
  return (
    <>
      <rect
        className="wlx-bar"
        x={c.x}
        y={c.y}
        width={c.width}
        height={c.height}
        rx={Math.min(2, c.width / 2)}
      />
      {c.clamped ? (
        <path className="wlx-break" d={`M${c.x - 1} ${cut + 3}L${c.x + c.width + 1} ${cut - 1}`} />
      ) : null}
    </>
  );
}

function Breadth({ s }: { s: ListSummary }) {
  const t = useT();
  return (
    <div className="wlx-breadth" data-testid="wlp-overview">
      <span>
        {[
          t('wlp.ovSymbols', { count: s.count }),
          t('wlp.ovUp', { n: s.up }),
          t('wlp.ovDown', { n: s.down }),
          ...(s.flat ? [t('wlp.ovFlat', { n: s.flat })] : []),
        ].join(', ')}
      </span>
      {s.avgChange !== null ? (
        <span>
          {t('wlx.average')}{' '}
          <span className={`rs-num ${changeClass(s.avgChange, 2)}`}>
            {fmtSigned(s.avgChange, 2, '%')}
          </span>
        </span>
      ) : null}
    </div>
  );
}
