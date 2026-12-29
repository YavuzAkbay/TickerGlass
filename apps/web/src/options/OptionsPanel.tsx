import { ChevronDown, Sigma } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, errorMessage, isUnsupported } from '../api/client';
import { useCapabilities, useProviderName } from '../api/provider';
import { useT, type MessageKey } from '../i18n';
import { useNow } from '../sidebar/hooks';
import { useChartView } from '../store/chartView';
import { PanelEmpty } from '../ui/PanelEmpty';
import { FilterMenu } from '../ui/FilterMenu';
import { Skeleton } from '../ui/Skeleton';
import { toast } from '../ui/Toast';
import { cachedOptions, fetchOptions, type OptionsResponse, type OptionsSummary } from './api';
import { ChainTable, type PickLeg } from './ChainTable';
import {
  buildRows,
  DASH,
  fmtIv,
  fmtMove,
  fmtPct,
  fmtQuote,
  fmtRange,
  fmtRatio,
  fmtStrike,
} from './chain';
import { ExpiryStrip } from './ExpiryStrip';
import { fmtMoney } from './money';
import {
  OPT_COLS,
  OPT_SIDES,
  pickedExpiry,
  useOptionsPrefs,
  type OptCols,
  type OptSide,
} from './prefs';
import { SmileChart } from './SmileChart';
import { Builder } from './strategy/Builder';
import { addPick, legFromCell } from './strategy/fromChain';
import { netCost } from './strategy/payoff';
import { MAX_LEGS, selectDraft, useStrategies } from './strategy/store';
import '../ui/section.css';
import './options.css';

const SIDE_KEYS: Record<OptSide, MessageKey> = {
  both: 'opt.side.both',
  calls: 'opt.side.calls',
  puts: 'opt.side.puts',
};
const COL_KEYS: Record<OptCols, MessageKey> = {
  quotes: 'opx.cols.quotes',
  activity: 'opx.cols.activity',
  last: 'opx.cols.last',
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
 * expiry of the same symbol loads, `stale` keeps the last chain so strip and payoff stay usable.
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
    <dl className="sx-stats" aria-label={t('opt.sum.label')} data-testid="opt-summary">
      {cells.map(([id, label, value]) => (
        <div key={id} data-testid={`opt-sum-${id}`}>
          <dt>{t(label)}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Chain, smile and summary of one expiry. */
function ChainColumn({ symbol, data }: { symbol: string; data: OptionsResponse }) {
  const t = useT();
  const { side, cols, smile, showMove } = useOptionsPrefs();
  const set = useOptionsPrefs.getState().set;
  const rows = useMemo(() => buildRows(data.calls, data.puts), [data]);
  const legs = useStrategies(selectDraft(symbol))?.legs;
  const marked = useMemo(
    () =>
      new Set(
        (legs ?? []).flatMap((l) =>
          l.expiry === data.expiry && l.strike !== undefined ? [l.strike] : [],
        ),
      ),
    [legs, data.expiry],
  );
  // Screen readers hear what a click in the chain did; the payoff shows it to everyone else.
  const [said, setSaid] = useState('');
  const expiry = data.expiry;
  const onPick = useCallback<PickLeg>(
    (kind, c, quote) => {
      const leg = legFromCell(kind, c, quote, expiry);
      if (!leg) return;
      const made = addPick(symbol, leg);
      if (!made) {
        toast(t('opt.sb.legCap', { max: MAX_LEGS }), 'error');
        return;
      }
      setSaid(
        t('opx.pick.added', {
          leg: `${t(quote === 'bid' ? 'opt.sb.sell' : 'opt.sb.buy')} ${Math.abs(made.qty)} ${t(kind === 'call' ? 'opt.leg.call' : 'opt.leg.put')} ${fmtStrike(made.strike ?? 0)}`,
        }),
      );
    },
    [symbol, expiry, t],
  );
  return (
    <>
      <div className="opt-bar">
        <FilterMenu
          label={t('opx.view')}
          testId="opt-view"
          active={side !== 'both' || cols !== 'quotes'}
          groups={[
            {
              id: 'side',
              label: t('opt.side'),
              options: OPT_SIDES.map((v) => ({ value: v, label: t(SIDE_KEYS[v]) })),
              selected: [side],
              onChange: ([v]) => set({ side: v as OptSide }),
            },
            {
              id: 'cols',
              label: t('opx.cols'),
              options: OPT_COLS.map((v) => ({ value: v, label: t(COL_KEYS[v]) })),
              selected: [cols],
              onChange: ([v]) => set({ cols: v as OptCols }),
            },
          ]}
        />
        <span className="sx-hint">{t(COL_KEYS[cols])}</span>
      </div>
      {rows.length === 0 ? (
        <Box testId="opt-empty" title={t('opt.emptyTitle')} text={t('opt.empty')} />
      ) : (
        <>
          <ChainTable
            rows={rows}
            spot={data.spot}
            currency={data.currency}
            side={side}
            cols={cols}
            marked={marked}
            move={data.summary}
            scrollKey={`${symbol}|${data.expiry ?? ''}`}
            onPick={onPick}
          />
          <p className="opt-note">{t('opx.hint')}</p>
        </>
      )}
      <span className="opt-said" aria-live="polite">
        {said}
      </span>
      <div className="opt-under">
        <details
          className="opt-fold"
          open={smile}
          onToggle={(e) => {
            if (e.currentTarget.open !== smile) set({ smile: e.currentTarget.open });
          }}
        >
          <summary data-testid="opt-smile-toggle">
            <ChevronDown size={14} aria-hidden="true" />
            {t('opx.smile')}
          </summary>
          {smile ? <SmileChart calls={data.calls} puts={data.puts} spot={data.spot} /> : null}
        </details>
        <SummaryStrip summary={data.summary} />
        <button
          type="button"
          className="sx-chip"
          aria-pressed={showMove}
          data-testid="opt-show-move"
          onClick={() => set({ showMove: !showMove })}
        >
          {t('opt.showMove')}
        </button>
        <p className="opt-note">{t('opt.note')}</p>
      </div>
    </>
  );
}

/** Docked: the payoff is below the chain, so this says what a click added and jumps to it. */
function LegsBar({
  symbol,
  currency,
  onShow,
}: {
  symbol: string;
  currency: string | null;
  onShow: () => void;
}) {
  const t = useT();
  const draft = useStrategies(selectDraft(symbol));
  if (!draft || draft.legs.length === 0) return null;
  const cost = netCost(draft);
  const net =
    Math.abs(cost) < 0.005
      ? t('opx.bar.even')
      : t(cost > 0 ? 'opx.bar.pay' : 'opx.bar.receive', {
          amount: fmtMoney(Math.abs(cost), currency),
        });
  const count = draft.legs.length;
  return (
    <button
      type="button"
      className="opt-legbar sx-narrow"
      data-testid="opt-legbar"
      onClick={onShow}
    >
      <span>
        {count === 1
          ? t('opx.bar.one', { cost: net })
          : t('opx.bar.many', { count: String(count), cost: net })}
      </span>
      <b>{t('opx.bar.show')}</b>
    </button>
  );
}

export function OptionsPanel() {
  const t = useT();
  const provider = useProviderName();
  const caps = useCapabilities();
  const symbol = useChartView((s) => s.symbol);
  const pick = useOptionsPrefs((s) => s.pick);
  const expiry = pickedExpiry(pick, symbol);
  const now = useNow(3_600_000);
  const { load, stale, retry } = useOptions(symbol, expiry, caps.options);
  const root = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLElement>(null);

  const data = load.kind === 'ready' ? load.data : null;
  // The last chain of the symbol keeps the strip and the payoff up while another expiry loads.
  const shown = data ?? stale;

  const error =
    load.kind === 'error' ? (
      <div className="rs-error opt-error" role="alert">
        <span>{t('opt.error', { error: load.error })}</span>
        <button type="button" className="io-btn rs-error-btn" onClick={retry}>
          {t('nav.retry')}
        </button>
      </div>
    ) : null;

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
  else if (!shown) body = error ?? <Skeleton />;
  else
    body = (
      <>
        <ExpiryStrip
          symbol={symbol}
          expiries={shown.expiries}
          selected={data?.expiry ?? expiry ?? shown.expiry}
          now={now}
          current={data && { expiry: data.expiry, pct: data.summary.expectedMovePct }}
          onPick={(d) => useOptionsPrefs.getState().setExpiry(symbol, d)}
        />
        <div className="sx-cols opt-cols">
          <div className="opt-main">
            {data ? <ChainColumn symbol={symbol} data={data} /> : (error ?? <Skeleton />)}
          </div>
          <LegsBar
            symbol={symbol}
            currency={shown.currency}
            onShow={() => {
              const box = root.current;
              const to = side.current;
              if (!box || !to) return;
              const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
              box.scrollTo({ top: to.offsetTop, behavior: calm ? 'auto' : 'smooth' });
              to.focus({ preventScroll: true });
            }}
          />
          <aside className="sx-side opt-side" ref={side} tabIndex={-1}>
            <Builder symbol={symbol} data={shown} busy={!data} />
          </aside>
        </div>
      </>
    );

  return (
    <div className="sx opt-panel" data-testid="opt-panel" ref={root}>
      {body}
    </div>
  );
}
