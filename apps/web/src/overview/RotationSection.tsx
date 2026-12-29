import { ChevronDown, Compass } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useT } from '../i18n';
import { QUADRANT_LABEL, RrgChart, type ChartSeries } from '../rrg/RrgChart';
import { computeRrg, quadrantOf, WINDOW, type RrgFrame, type RrgPoint } from '../rrg/math';
import {
  BENCHMARKS,
  MAX_TAIL,
  MIN_TAIL,
  RRG_FRAMES,
  SOURCE_SECTORS,
  isRrgSource,
  listMembers,
  listSource,
  normalizeBenchmark,
  seriesColor,
  seriesDash,
  LIST_PREFIX,
} from '../rrg/model';
import { useRrgCloses } from '../rrg/useRrgCloses';
import { openInChart } from '../screener/page/actions';
import { ErrorBox } from '../ui/ErrorBox';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Popover } from '../ui/Popover';
import '../ui/section.css';
import { Skeleton } from '../ui/Skeleton';
import { useWatchlistStore } from '../watchlist/store';
import { sortedLists } from '../watchlist/model';
import { useSeen } from './useSeen';
import { SECTORS } from './model';
import { useOverviewPrefs } from './prefs';

interface Member {
  symbol: string;
  name: string | null;
  /** Position in the source's full list: the colour does not change with the benchmark. */
  index: number;
}

const fmt2 = (v: number) => v.toFixed(2);

const isPreset = (v: string) => (BENCHMARKS as readonly string[]).includes(v);

/**
 * Benchmark switch (SPY, QQQ, ^GSPC) and a custom symbol field. The active benchmark stays pressed
 * until a valid custom symbol is committed (Enter or blur); an empty blur closes the field.
 */
function BenchmarkPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (symbol: string) => void;
}) {
  const t = useT();
  const custom = !isPreset(value);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(custom ? value : '');
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const open = editing || custom;
  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  const close = () => {
    setEditing(false);
    setInvalid(false);
    setText(custom ? value : '');
  };
  const commit = () => {
    if (text.trim() === '') return close();
    const s = normalizeBenchmark(text);
    setInvalid(s === null);
    if (!s) return;
    onChange(s);
    setEditing(false);
    setText(isPreset(s) ? '' : s);
  };

  return (
    <>
      <div className="sx-row">
        <span>{t('rrg.benchmark')}</span>
        <div className="sx-seg" role="group" aria-label={t('rrg.benchmark')}>
          {BENCHMARKS.map((b) => (
            <button
              key={b}
              type="button"
              aria-pressed={value === b}
              data-testid={`rrg-bench-${b}`}
              onClick={() => {
                setEditing(false);
                setInvalid(false);
                setText('');
                onChange(b);
              }}
            >
              {b}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={custom}
            data-testid="rrg-bench-custom"
            onClick={() => setEditing(true)}
          >
            {t('rrg.benchmark.custom')}
          </button>
        </div>
      </div>
      {open ? (
        <input
          ref={input}
          className="io-input rrg-bench-input io-enter ov-num"
          aria-label={t('rrg.benchmark.input')}
          aria-invalid={invalid}
          placeholder={t('rrg.benchmark.placeholder')}
          maxLength={20}
          spellCheck={false}
          autoCapitalize="characters"
          value={text}
          data-testid="rrg-bench-input"
          onChange={(e) => {
            setInvalid(false);
            setText(e.target.value.toUpperCase());
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            else if (e.key === 'Escape' && (editing || custom)) {
              e.stopPropagation();
              close();
            }
          }}
        />
      ) : null}
    </>
  );
}

/**
 * Relative Rotation Graph of the 11 sector ETFs or a watchlist against a benchmark. Loads once
 * scrolled into view. docs/overview.md.
 */
export function RotationSection({ highlight }: { highlight: string | null }) {
  const t = useT();
  const ref = useRef<HTMLElement>(null);
  const seen = useSeen(ref);
  const prefs = useOverviewPrefs();
  const lists = useWatchlistStore((s) => s.lists);
  const listsSorted = useMemo(() => sortedLists(lists), [lists]);
  const [focus, setFocus] = useState<string | null>(null);
  const [optionsBtn, setOptionsBtn] = useState<HTMLButtonElement | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const loaded = useWatchlistStore((s) => s.loaded);
  // Rotation state of watchlists that were deleted goes away (once the lists have loaded).
  useEffect(() => {
    if (loaded) useOverviewPrefs.getState().pruneRrg(Object.keys(lists));
  }, [loaded, lists]);

  const source =
    isRrgSource(prefs.rrgSource) &&
    (prefs.rrgSource === SOURCE_SECTORS || lists[prefs.rrgSource.slice(LIST_PREFIX.length)])
      ? prefs.rrgSource
      : SOURCE_SECTORS;
  const bench = prefs.rrgBenchmark;
  const frame: RrgFrame = prefs.rrgFrame;
  const tail = prefs.rrgTail;

  const { members, capped } = useMemo(() => {
    let list: Member[];
    let cap = false;
    if (source === SOURCE_SECTORS)
      list = SECTORS.map((s, index) => ({ symbol: s.symbol, name: t(s.name), index }));
    else {
      const m = listMembers(lists[source.slice(LIST_PREFIX.length)] ?? { items: [] });
      list = m.symbols.map((symbol, index) => ({ symbol, name: null, index }));
      cap = m.capped;
    }
    return { members: list.filter((m) => m.symbol !== bench), capped: cap };
  }, [source, lists, bench, t]);

  const symbols = useMemo(() => [bench, ...members.map((m) => m.symbol)], [bench, members]);
  const data = useRrgCloses(symbols, seen);
  const hidden = useMemo(() => new Set(prefs.rrgHidden[source] ?? []), [prefs.rrgHidden, source]);

  const rows = useMemo(() => {
    const benchCloses = data.closes[bench];
    return members.map((m) => {
      const closes = data.closes[m.symbol];
      const res =
        benchCloses && closes ? computeRrg(m.symbol, benchCloses, closes, frame, tail) : null;
      return {
        ...m,
        color: seriesColor(m.index),
        dash: seriesDash(m.index),
        points: res?.points ?? null,
        partial: res?.partial ?? false,
        loaded: !!closes,
      };
    });
  }, [data.closes, members, bench, frame, tail]);

  const plotted = rows.filter((r) => r.points !== null);
  const series: ChartSeries[] = plotted
    .filter((r) => !hidden.has(r.symbol))
    .map((r) => ({
      symbol: r.symbol,
      color: r.color,
      points: r.points!,
      partial: r.partial,
      dash: r.dash,
    }));
  const noHistory = rows.filter((r) => r.loaded && r.points === null).map((r) => r.symbol);
  const noData = rows
    .filter((r) => !r.loaded && data.failed.includes(r.symbol))
    .map((r) => r.symbol);
  const benchFailed = data.failed.includes(bench);

  const sourceOptions = [
    { id: SOURCE_SECTORS, name: t('rrg.source.sectors') },
    ...listsSorted.map((l) => ({ id: listSource(l.id), name: l.name })),
  ];

  // The sector picked on the page stands out until another series is hovered.
  const shown =
    focus ??
    (source === SOURCE_SECTORS && series.some((s) => s.symbol === highlight) ? highlight : null);

  let body;
  if (data.loading || !seen)
    body = (
      <div className="ov-wait ov-wait-rrg">
        <Skeleton />
      </div>
    );
  else if (benchFailed)
    body = (
      <ErrorBox
        className="ov-inline-error"
        message={t('rrg.error', { symbol: bench })}
        retry={data.retry}
      />
    );
  else if (members.length === 0)
    body = (
      <PanelEmpty
        icon={Compass}
        title={t('rrg.emptyTitle')}
        text={t('rrg.emptyList')}
        testId="rrg-empty"
      />
    );
  else
    body = (
      <div className="io-enter">
        <div className="rrg-body">
          <div className="rrg-plot">
            {series.length > 0 ? (
              <RrgChart series={series} focus={shown} onFocus={setFocus} onOpen={openInChart} />
            ) : (
              <PanelEmpty
                icon={Compass}
                title={t('rrg.emptyTitle')}
                text={t(plotted.length ? 'rrg.emptyHidden' : 'rrg.noHistory', {
                  symbols: noHistory.join(', '),
                })}
                testId="rrg-empty"
              />
            )}
          </div>
          <div className="rrg-legend-box">
            <div className="rrg-cols" aria-hidden="true">
              <span>{t('rrg.colSymbol')}</span>
              <span>{t('rrg.colName')}</span>
              <span>{t('rrg.colQuadrant')}</span>
              <span>{t('rrg.colRatio')}</span>
              <span>{t('rrg.colMom')}</span>
            </div>
            <ul className="rrg-legend" aria-label={t('rrg.legend')} data-testid="rrg-legend">
              {plotted.map((r) => {
                const head: RrgPoint = r.points![r.points!.length - 1]!;
                const off = hidden.has(r.symbol);
                return (
                  <li
                    key={r.symbol}
                    className={`rrg-row${off ? ' off' : ''}${focus === r.symbol ? ' focus' : ''}`}
                    data-testid={`rrg-row-${r.symbol}`}
                    onMouseEnter={() => setFocus(r.symbol)}
                    onMouseLeave={() => setFocus(null)}
                  >
                    <button
                      type="button"
                      className="rrg-toggle"
                      aria-pressed={!off}
                      aria-label={t(off ? 'rrg.show' : 'rrg.hide', { symbol: r.symbol })}
                      data-testid={`rrg-toggle-${r.symbol}`}
                      onClick={() => {
                        setFocus(null);
                        useOverviewPrefs.getState().toggleRrgHidden(source, r.symbol);
                      }}
                    >
                      <span
                        className="rrg-swatch"
                        style={
                          off
                            ? { borderColor: r.color }
                            : { background: r.color, borderColor: r.color }
                        }
                      />
                    </button>
                    <button
                      type="button"
                      className="rrg-open"
                      aria-label={t('rrg.open', { symbol: r.symbol })}
                      data-testid={`rrg-open-${r.symbol}`}
                      onFocus={() => setFocus(r.symbol)}
                      onBlur={() => setFocus(null)}
                      onClick={() => openInChart(r.symbol)}
                    >
                      <span className="rrg-sym ov-num">{r.symbol}</span>
                      <span className="rrg-name">{r.name ?? ''}</span>
                      <span className="rrg-quad">{t(QUADRANT_LABEL[quadrantOf(head)])}</span>
                      <span className="rrg-val ov-num" data-testid={`rrg-ratio-${r.symbol}`}>
                        {fmt2(head.ratio)}
                      </span>
                      <span className="rrg-val ov-num">{fmt2(head.mom)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
        {plotted.some((r) => r.partial) ? (
          <p className="ov-foot" data-testid="rrg-wtd">
            {t('rrg.weekToDateNote')}
          </p>
        ) : null}
        {noHistory.length > 0 && plotted.length > 0 ? (
          <p className="ov-foot" data-testid="rrg-nohistory">
            {t('rrg.noHistory', { symbols: noHistory.join(', ') })}
          </p>
        ) : null}
        {noData.length > 0 ? (
          <p className="ov-foot" data-testid="rrg-nodata">
            {t('rrg.loadFailed', { symbols: noData.join(', ') })}
          </p>
        ) : null}
        {capped ? <p className="ov-foot">{t('rrg.capped', { n: members.length })}</p> : null}
        <p className="ov-foot">{t('rrg.foot', { n: WINDOW[frame] })}</p>
      </div>
    );

  return (
    <section
      ref={ref}
      className="sx-block rrg"
      aria-labelledby="ov-h-rrg"
      data-testid="ov-rotation"
    >
      <div className="sx-head">
        <h3 id="ov-h-rrg">{t('rrg.title')}</h3>
      </div>
      <div className="rrg-controls">
        <select
          className="io-input rrg-select"
          aria-label={t('rrg.source')}
          data-testid="rrg-source"
          value={source}
          onChange={(e) => useOverviewPrefs.getState().setRrgSource(e.target.value)}
        >
          {sourceOptions.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
        <button
          ref={setOptionsBtn}
          type="button"
          className="fm-btn"
          aria-haspopup="dialog"
          aria-expanded={optionsOpen}
          data-testid="rrg-options"
          onClick={() => setOptionsOpen((o) => !o)}
        >
          <span>{t('mkt.rrg.options')}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
        <Popover
          anchor={optionsBtn}
          open={optionsOpen}
          onClose={() => setOptionsOpen(false)}
          ignore={[optionsBtn]}
          placement="bottom-start"
          sheet
        >
          <div className="rrg-options" role="group" aria-label={t('mkt.rrg.options')}>
            <BenchmarkPicker
              value={bench}
              onChange={(s) => useOverviewPrefs.getState().setRrgBenchmark(s)}
            />
            <div className="sx-row">
              <span>{t('rrg.frame')}</span>
              <div className="sx-seg" role="group" aria-label={t('rrg.frame')}>
                {RRG_FRAMES.map((f) => (
                  <button
                    key={f}
                    type="button"
                    aria-pressed={frame === f}
                    data-testid={`rrg-frame-${f}`}
                    onClick={() => useOverviewPrefs.getState().setRrgFrame(f)}
                  >
                    {t(`rrg.frame.${f}`)}
                  </button>
                ))}
              </div>
            </div>
            <label className="sx-row">
              <span>{t('rrg.tail')}</span>
              <span className="rrg-tail">
                <input
                  type="range"
                  className="sx-range"
                  style={
                    {
                      '--at': `${((tail - MIN_TAIL) / (MAX_TAIL - MIN_TAIL)) * 100}%`,
                    } as CSSProperties
                  }
                  min={MIN_TAIL}
                  max={MAX_TAIL}
                  step={1}
                  value={tail}
                  aria-label={t('rrg.tail')}
                  aria-valuetext={t('rrg.tailLength', { n: tail })}
                  data-testid="rrg-tail"
                  onChange={(e) => useOverviewPrefs.getState().setRrgTail(Number(e.target.value))}
                />
                <span className="ov-num rrg-tail-n" data-testid="rrg-tail-n">
                  {tail}
                </span>
              </span>
            </label>
          </div>
        </Popover>
      </div>
      {body}
    </section>
  );
}
