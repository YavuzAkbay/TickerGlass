import { Sigma } from 'lucide-react';
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ApiError, errorMessage, isUnsupported } from '../api/client';
import { useCapabilities, useProviderName } from '../api/provider';
import { Skeleton } from '../ui/Skeleton';
import { useT, type MessageKey } from '../i18n';
import { fmtPrice } from '../sidebar/format';
import { useNow } from '../sidebar/hooks';
import { useChartView } from '../store/chartView';
import { PanelEmpty } from '../ui/PanelEmpty';
import {
  cachedOptions,
  fetchOptions,
  type OptionContract,
  type OptionsResponse,
  type OptionsSummary,
} from './api';
import {
  buildRows,
  DASH,
  expiryOption,
  fmtCount,
  fmtIv,
  fmtMove,
  fmtPct,
  fmtQuote,
  fmtRange,
  fmtRatio,
  fmtStrike,
  nearestStrikeIndex,
  rowsOfSide,
  spotDividerIndex,
  type ChainRow,
} from './chain';
import {
  OPT_SIDES,
  OPT_TABS,
  pickedExpiry,
  useOptionsPrefs,
  type OptSide,
  type OptTab,
} from './prefs';
import { SmileChart } from './SmileChart';
import { Builder } from './strategy/Builder';
import { legFromCell, quoteOf, type QuoteSide } from './strategy/fromChain';
import { MAX_LEGS, useStrategies } from './strategy/store';
import type { Leg } from './strategy/types';
import { actionToast, toast } from '../ui/Toast';
import './options.css';

const TAB_KEYS: Record<OptTab, MessageKey> = {
  chain: 'opt.tab.chain',
  smile: 'opt.tab.smile',
  builder: 'opt.tab.builder',
};
const SIDE_KEYS: Record<OptSide, MessageKey> = {
  both: 'opt.side.both',
  calls: 'opt.side.calls',
  puts: 'opt.side.puts',
};

type Load =
  | { kind: 'loading' }
  /** The symbol has no listed options (404). */
  | { kind: 'none' }
  | { kind: 'unsupported' }
  | { kind: 'error'; error: string }
  | { kind: 'ready'; data: OptionsResponse };

/**
 * The chain of `symbol` for the picked expiry. Shows a warm cached answer at once; while another
 * expiry of the same symbol loads, `shown` keeps the last chain so the expiry list stays usable.
 */
function useOptions(symbol: string, expiry: string | undefined, enabled: boolean) {
  const [nonce, setNonce] = useState(0);
  const [done, setDone] = useState<{ key: string; load: Load } | null>(null);
  const [last, setLast] = useState<OptionsResponse | null>(null);
  const key = `${symbol}|${expiry ?? ''}|${nonce}`;

  useEffect(() => {
    if (!enabled) return;
    const ctl = new AbortController();
    const finish = (load: Load) => {
      if (ctl.signal.aborted) return;
      setDone({ key, load });
      if (load.kind === 'ready') setLast(load.data);
    };
    fetchOptions(symbol, expiry, ctl.signal).then(
      (data) => finish({ kind: 'ready', data }),
      (e: unknown) =>
        finish(
          isUnsupported(e)
            ? { kind: 'unsupported' }
            : e instanceof ApiError && e.status === 404
              ? { kind: 'none' }
              : { kind: 'error', error: errorMessage(e) },
        ),
    );
    return () => ctl.abort();
  }, [symbol, expiry, enabled, key]);

  const warm = nonce === 0 ? cachedOptions(symbol, expiry) : undefined;
  const settled = done && done.key === key ? done.load : null;
  const load: Load = settled ?? (warm ? { kind: 'ready', data: warm } : { kind: 'loading' });
  const stale = last && last.symbol.toUpperCase() === symbol.toUpperCase() ? last : null;
  return { load, stale, retry: () => setNonce((n) => n + 1) };
}

function Box({ title, text, testId }: { title: string; text?: string; testId: string }) {
  return <PanelEmpty icon={Sigma} title={title} text={text} testId={testId} />;
}

function Seg<T extends string>(props: {
  label: string;
  items: readonly T[];
  value: T;
  text: (item: T) => string;
  onPick: (item: T) => void;
  testId: string;
}) {
  return (
    <div className="wl-seg opt-seg" role="group" aria-label={props.label}>
      {props.items.map((it) => (
        <button
          key={it}
          type="button"
          aria-pressed={props.value === it}
          data-testid={`${props.testId}-${it}`}
          onClick={() => props.onPick(it)}
        >
          {props.text(it)}
        </button>
      ))}
    </div>
  );
}

/** ATM IV, expected move with its range, straddle and put/call ratios of the chosen expiry. */
export function SummaryStrip({ summary }: { summary: OptionsSummary }) {
  const t = useT();
  const cells: [string, MessageKey, string][] = [
    ['atmIv', 'opt.sum.atmIv', fmtIv(summary.atmIv)],
    [
      'move',
      'opt.sum.move',
      summary.expectedMove === null
        ? DASH
        : `${fmtMove(summary.expectedMove)} (${fmtPct(summary.expectedMovePct)})`,
    ],
    ['range', 'opt.sum.range', fmtRange(summary)],
    ['straddle', 'opt.sum.straddle', fmtQuote(summary.straddle)],
    ['pcVol', 'opt.sum.pcVol', fmtRatio(summary.putCallVolume)],
    ['pcOi', 'opt.sum.pcOi', fmtRatio(summary.putCallOi)],
  ];
  return (
    <dl className="opt-sum" aria-label={t('opt.sum.label')} data-testid="opt-summary">
      {cells.map(([id, label, value]) => (
        <div key={id} className="opt-sum-cell" data-testid={`opt-sum-${id}`}>
          <dt>{t(label)}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const SIDE_COLS = [
  ['bid', 'opt.col.bid'],
  ['ask', 'opt.col.ask'],
  ['last', 'opt.col.last'],
  ['iv', 'opt.col.iv'],
  ['vol', 'opt.col.vol'],
  ['oi', 'opt.col.oi'],
] as const satisfies readonly (readonly [string, MessageKey])[];

/** A bid / ask cell that adds a leg: the contract, which quote and the side it sits on. */
export type PickLeg = (kind: 'call' | 'put', c: OptionContract, quote: QuoteSide) => void;

function cellValues(c: OptionContract | null): string[] {
  return [
    fmtQuote(c?.bid),
    fmtQuote(c?.ask),
    fmtQuote(c?.last),
    fmtIv(c?.iv),
    fmtCount(c?.volume),
    fmtCount(c?.openInterest),
  ];
}

function SideCells({
  c,
  side,
  onPick,
}: {
  c: OptionContract | null;
  side: 'call' | 'put';
  onPick?: PickLeg | undefined;
}) {
  const t = useT();
  return (
    <>
      {cellValues(c).map((v, i) => {
        const id = SIDE_COLS[i]![0];
        const quote = id === 'bid' || id === 'ask' ? id : null;
        const pickable = onPick && c && quote !== null && quoteOf(c, quote) !== null;
        const cls = `rs-num opt-${side}${c?.itm ? ' itm' : ''}${pickable ? ' opt-pick' : ''}`;
        return (
          <td key={id} className={cls} data-testid={`opt-${side}-${id}`}>
            {pickable && quote ? (
              <button
                type="button"
                className="opt-pick-btn"
                aria-label={t(quote === 'bid' ? 'opt.pick.sell' : 'opt.pick.buy', {
                  side: t(side === 'call' ? 'opt.leg.call' : 'opt.leg.put'),
                  strike: String(c.strike ?? ''),
                  price: v,
                })}
                onClick={() => onPick(side, c, quote)}
              >
                {v}
              </button>
            ) : (
              v
            )}
          </td>
        );
      })}
    </>
  );
}

/** Calls left, strike in the middle, puts right; a divider where the spot falls. */
export function ChainTable({
  rows,
  spot,
  currency,
  side = 'both',
  onPick,
}: {
  rows: readonly ChainRow[];
  spot: number | null;
  currency?: string | null | undefined;
  side?: OptSide;
  /** Makes the bid and ask cells buttons that add a leg to the strategy builder. */
  onPick?: PickLeg;
}) {
  const t = useT();
  const shown = rowsOfSide(rows, side);
  const near = nearestStrikeIndex(
    shown.map((r) => r.strike),
    spot,
  );
  const divider = spotDividerIndex(shown, spot);
  const showCalls = side !== 'puts';
  const showPuts = side !== 'calls';
  const span = 1 + (showCalls ? SIDE_COLS.length : 0) + (showPuts ? SIDE_COLS.length : 0);
  const spotRow = (
    <tr key="spot" className="opt-spot" data-testid="opt-spot">
      <td colSpan={span}>
        <span>{t('opt.spot', { price: fmtPrice(spot, 2) })}</span>
      </td>
    </tr>
  );
  // A chain wider than the panel opens on the strike column (calls left, puts right of it).
  const scroll = useRef<HTMLDivElement>(null);
  const strikeHead = useRef<HTMLTableCellElement>(null);
  useLayoutEffect(() => {
    const box = scroll.current;
    // The header cell, not a body one: those are sticky, so their offset moves with the scroll.
    const head = strikeHead.current;
    if (!box || !head || box.scrollWidth <= box.clientWidth) return;
    box.scrollLeft = head.offsetLeft - (box.clientWidth - head.offsetWidth) / 2;
  }, [rows, side]);
  return (
    <div className="opt-scroll" ref={scroll}>
      <table className="opt-table" data-testid="opt-chain">
        {currency ? <caption className="opt-cap">{t('opt.currency', { currency })}</caption> : null}
        <thead>
          <tr className="opt-group">
            {showCalls ? (
              <th scope="colgroup" colSpan={SIDE_COLS.length} className="opt-call-head">
                {t('opt.calls')}
              </th>
            ) : null}
            <th scope="col" aria-label={t('opt.col.strike')} />
            {showPuts ? (
              <th scope="colgroup" colSpan={SIDE_COLS.length} className="opt-put-head">
                {t('opt.puts')}
              </th>
            ) : null}
          </tr>
          <tr>
            {showCalls
              ? SIDE_COLS.map(([id, key]) => (
                  <th key={`c${id}`} scope="col" className="rs-num">
                    {t(key)}
                  </th>
                ))
              : null}
            <th ref={strikeHead} scope="col" className="rs-num opt-strike-head">
              {t('opt.col.strike')}
            </th>
            {showPuts
              ? SIDE_COLS.map(([id, key]) => (
                  <th key={`p${id}`} scope="col" className="rs-num">
                    {t(key)}
                  </th>
                ))
              : null}
          </tr>
        </thead>
        <tbody>
          {shown.map((r, i) => (
            <Fragment key={r.strike}>
              {i === divider ? spotRow : null}
              <tr
                className={`opt-row${i === near ? ' atm' : ''}`}
                data-testid={`opt-row-${fmtStrike(r.strike)}`}
                aria-current={i === near ? 'true' : undefined}
              >
                {showCalls ? <SideCells c={r.call} side="call" onPick={onPick} /> : null}
                <th scope="row" className="rs-num opt-strike">
                  {fmtStrike(r.strike)}
                </th>
                {showPuts ? <SideCells c={r.put} side="put" onPick={onPick} /> : null}
              </tr>
            </Fragment>
          ))}
          {divider === shown.length ? spotRow : null}
        </tbody>
      </table>
    </div>
  );
}

/** Add the clicked quote to the symbol's strategy and offer to open the builder. */
export function addLegFromChain(
  symbol: string,
  data: OptionsResponse,
  kind: 'call' | 'put',
  c: OptionContract,
  quote: QuoteSide,
  notify: (message: string, open: () => void, label: string) => void,
  texts: { added: string; open: string; full: string },
): Leg | null {
  const leg = legFromCell(kind, c, quote, data.expiry);
  if (!leg) return null;
  const made = useStrategies.getState().addLeg(symbol, leg);
  if (!made) {
    toast(texts.full, 'error');
    return null;
  }
  notify(texts.added, () => useOptionsPrefs.getState().set({ tab: 'builder' }), texts.open);
  return made;
}

function ChainView({
  data,
  tab,
  side,
  symbol,
}: {
  data: OptionsResponse;
  tab: OptTab;
  side: OptSide;
  symbol: string;
}) {
  const t = useT();
  const rows = useMemo(() => buildRows(data.calls, data.puts), [data]);
  const onPick: PickLeg = (kind, c, quote) => {
    const label = `${t(quote === 'bid' ? 'opt.sb.sell' : 'opt.sb.buy')} 1 ${t(kind === 'call' ? 'opt.leg.call' : 'opt.leg.put')} ${c.strike ?? ''}`;
    addLegFromChain(
      symbol,
      data,
      kind,
      c,
      quote,
      (message, open, action) => actionToast(message, [{ label: action, run: open }], 'info', 5000),
      {
        added: t('opt.pick.added', { leg: label }),
        open: t('opt.pick.open'),
        full: t('opt.sb.legCap', { max: MAX_LEGS }),
      },
    );
  };
  if (rows.length === 0)
    return <Box testId="opt-empty" title={t('opt.emptyTitle')} text={t('opt.empty')} />;
  if (tab === 'smile') return <SmileChart calls={data.calls} puts={data.puts} spot={data.spot} />;
  return (
    <ChainTable rows={rows} spot={data.spot} currency={data.currency} side={side} onPick={onPick} />
  );
}

export function OptionsPanel() {
  const t = useT();
  const provider = useProviderName();
  const caps = useCapabilities();
  const symbol = useChartView((s) => s.symbol);
  const { tab, side, showMove, pick } = useOptionsPrefs();
  const expiry = pickedExpiry(pick, symbol);
  const now = useNow(3_600_000);
  const { load, stale, retry } = useOptions(symbol, expiry, caps.options);

  const data = load.kind === 'ready' ? load.data : null;
  const header = data ?? (load.kind === 'loading' ? stale : null);

  let body: ReactNode;
  if (!caps.options || load.kind === 'unsupported')
    body = (
      <Box
        testId="opt-unsupported"
        title={t('opt.unsupportedTitle')}
        text={t('opt.unsupported', { provider })}
      />
    );
  else if (load.kind === 'none') body = <Box testId="opt-none" title={t('opt.none', { symbol })} />;
  else if (load.kind === 'error')
    body = (
      <div className="rs-error opt-error" role="alert">
        <span>{t('opt.error', { error: load.error })}</span>
        <button type="button" className="io-btn rs-error-btn" onClick={retry}>
          {t('nav.retry')}
        </button>
      </div>
    );
  else if (!data) body = <Skeleton />;
  else if (tab === 'builder') body = <Builder symbol={symbol} data={data} />;
  else body = <ChainView data={data} tab={tab} side={side} symbol={symbol} />;

  const usable = caps.options && (load.kind === 'ready' || load.kind === 'loading');
  return (
    <div className="opt-panel" data-testid="opt-panel">
      {usable ? (
        <>
          <div className="opt-tools">
            <select
              className="io-input opt-select"
              aria-label={t('opt.expiry')}
              data-testid="opt-expiry"
              value={header?.expiry ?? ''}
              disabled={!header || header.expiries.length === 0}
              onChange={(e) => useOptionsPrefs.getState().setExpiry(symbol, e.target.value || null)}
            >
              {header?.expiries.map((d) => (
                <option key={d} value={d}>
                  {expiryOption(d, now)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="opt-chip"
              aria-pressed={showMove}
              data-testid="opt-show-move"
              onClick={() => useOptionsPrefs.getState().set({ showMove: !showMove })}
            >
              {t('opt.showMove')}
            </button>
          </div>
          {header ? <SummaryStrip summary={header.summary} /> : null}
          <div className="opt-tools">
            <Seg
              label={t('opt.tabs')}
              items={OPT_TABS}
              value={tab}
              text={(k) => t(TAB_KEYS[k])}
              onPick={(k) => useOptionsPrefs.getState().set({ tab: k })}
              testId="opt-tab"
            />
            {tab === 'chain' ? (
              <Seg
                label={t('opt.side')}
                items={OPT_SIDES}
                value={side}
                text={(k) => t(SIDE_KEYS[k])}
                onPick={(k) => useOptionsPrefs.getState().set({ side: k })}
                testId="opt-side"
              />
            ) : null}
          </div>
        </>
      ) : null}
      <div className="opt-body">{body}</div>
      <p className="opt-note">{t('opt.note')}</p>
    </div>
  );
}
