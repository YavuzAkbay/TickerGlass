/** Options strategy builder: templates, payoff chart, figures and legs (roadmap v4 D7a). */
import { ChevronDown, LoaderCircle } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { errorMessage } from '../../api/client';
import { useT, type MessageKey } from '../../i18n';
import { fmtPrice, fmtSigned, isNum } from '../../sidebar/format';
import { Reveal } from '../../ui/Reveal';
import { toast } from '../../ui/Toast';
import { fetchOptions, type OptionContract, type OptionsResponse } from '../api';
import { DASH, fmtExpiry } from '../chain';
import { fmtMoney } from '../money';
import { LegRow } from './LegRow';
import { NumField } from './NumField';
import {
  expiryAnalysis,
  expirySec,
  firstExpiry,
  netCost,
  netGreeks,
  priceRange,
  probProfit,
} from './payoff';
import { PayoffChart } from './PayoffChart';
import { contractOf, midOf, quotePatch } from './quotes';
import { SavedMenu } from './SavedMenu';
import { MAX_LEGS, selectDraft, useStrategies } from './store';
import { buildTemplate, TEMPLATES } from './templates';
import { DEFAULT_MULTIPLIER, type Leg, type PricingEnv, type Strategy } from './types';

/** Listed first in the menu, most used first. */
const COMMON = [
  'long_call',
  'bull_call_spread',
  'long_straddle',
  'iron_condor',
  'long_put',
  'covered_call',
];
const ORDERED = [
  ...COMMON.flatMap((id) => TEMPLATES.filter((x) => x.id === id)),
  ...TEMPLATES.filter((x) => !COMMON.includes(x.id)),
];
/** What a template made, so the menu keeps naming it until a leg is changed. */
const signature = (legs: readonly Leg[]): string =>
  legs.map((l) => `${l.kind}${l.qty}@${l.strike ?? ''}/${l.expiry ?? ''}`).join();

const DAY = 86_400;

/**
 * Chains of the given expiries: the shown one, then fetched ones (refetched on `nonce`), keyed by
 * symbol so another symbol never sees them. `failed` lists expiries whose chain could not load.
 */
function useChains(
  symbol: string,
  expiries: readonly string[],
  base: OptionsResponse,
  nonce: number,
): { chains: Record<string, OptionsResponse>; failed: ReadonlySet<string> } {
  const sym = symbol.toUpperCase();
  const [loaded, setLoaded] = useState<Record<string, OptionsResponse>>({});
  const [bad, setBad] = useState<Record<string, true>>({});
  const wanted = expiries.join(',');
  useEffect(() => {
    const ctl = new AbortController();
    for (const expiry of wanted.split(',').filter(Boolean)) {
      if (expiry === base.expiry && base.symbol.toUpperCase() === sym) continue;
      const k = `${sym}|${expiry}`;
      fetchOptions(sym, expiry, ctl.signal).then(
        (data) => {
          if (ctl.signal.aborted) return;
          setLoaded((l) => ({ ...l, [k]: data }));
          setBad((b) => {
            const { [k]: _ok, ...rest } = b;
            return rest;
          });
        },
        () => {
          if (!ctl.signal.aborted) setBad((b) => ({ ...b, [k]: true }));
        },
      );
    }
    return () => ctl.abort();
  }, [sym, wanted, base.expiry, base.symbol, nonce]);
  return useMemo(() => {
    const chains: Record<string, OptionsResponse> = {};
    const failed = new Set<string>();
    for (const e of wanted.split(',').filter(Boolean)) {
      const k = `${sym}|${e}`;
      const c = e === base.expiry && base.symbol.toUpperCase() === sym ? base : loaded[k];
      if (c) chains[e] = c;
      else if (bad[k]) failed.add(e);
    }
    return { chains, failed };
  }, [wanted, base, loaded, bad, sym]);
}

function Figure({
  id,
  label,
  value,
  note,
}: {
  id: string;
  label: string;
  value: string;
  note?: string | undefined;
}) {
  return (
    <div data-testid={`opt-sb-${id}`}>
      <dt>{label}</dt>
      <dd>
        {value}
        {note ? (
          <span className="opt-approx" title={note}>
            {' '}
            ~
          </span>
        ) : null}
      </dd>
    </div>
  );
}

/** The summary figures of the strategy (an exported pure view, so it renders without chains). */
export function SummaryChips({
  strategy,
  env,
  vol,
  currency,
}: {
  strategy: Strategy;
  env: PricingEnv;
  vol: number | null;
  currency?: string | null;
}) {
  const t = useT();
  const analysis = useMemo(() => expiryAnalysis(strategy, env), [strategy, env]);
  const greeks = useMemo(() => netGreeks(strategy, env), [strategy, env]);
  const cost = netCost(strategy);
  const pop = vol !== null ? probProfit(strategy, env, vol) : null;
  const approx = analysis.approx ? t('opt.sb.approx') : undefined;
  const bound = (v: number | 'unlimited') =>
    v === 'unlimited' ? t('opt.sb.unlimited') : fmtMoney(Math.abs(v), currency);
  const even = Math.abs(cost) < 0.005;
  const greek = (id: string, label: MessageKey, v: number, digits = 2) => (
    <Figure id={id} label={t(label)} value={fmtSigned(v, digits)} />
  );
  return (
    <div data-testid="opt-sb-summary">
      <div className="sx-block">
        <dl className="sx-stats" aria-label={t('opt.sb.sum.label')}>
          <Figure
            id="cost"
            label={t(even ? 'opt.sb.even' : cost > 0 ? 'opx.pay' : 'opx.receive')}
            value={fmtMoney(Math.abs(cost), currency)}
          />
          <Figure
            id="maxProfit"
            label={t('opx.maxProfit')}
            value={bound(analysis.maxProfit)}
            note={approx}
          />
          <Figure
            id="maxLoss"
            label={t('opx.maxLoss')}
            value={bound(analysis.maxLoss)}
            note={approx}
          />
          <Figure
            id="pop"
            label={t('opx.pop')}
            value={pop === null ? DASH : `${fmtPrice(pop * 100, 0)}%`}
            note={t('opt.sb.approx')}
          />
          <Figure
            id="breakevens"
            label={t('opx.breakevens')}
            value={
              analysis.breakevens.length
                ? analysis.breakevens.map((b) => fmtPrice(b, 2)).join(', ')
                : t('opt.sb.none')
            }
            note={approx}
          />
        </dl>
      </div>
      <div className="sx-block opt-greeks">
        <dl className="sx-stats">
          {greek('delta', 'opx.delta', greeks.delta)}
          {greek('gamma', 'opx.gamma', greeks.gamma, 3)}
          {greek('theta', 'opx.theta', greeks.theta)}
          {greek('vega', 'opx.vega', greeks.vega)}
        </dl>
      </div>
    </div>
  );
}

/** Mean implied volatility of the option legs, the fallback when no chain gives an ATM IV. */
function legVol(strategy: Strategy): number | null {
  const ivs = strategy.legs.map((l) => l.iv).filter((v): v is number => isNum(v) && v > 0);
  return ivs.length ? ivs.reduce((a, b) => a + b, 0) / ivs.length : null;
}

const emptyStrategy = (symbol: string): Strategy => ({
  id: 'empty',
  name: '',
  symbol,
  legs: [],
  multiplier: DEFAULT_MULTIPLIER,
  createdAt: 0,
  updatedAt: 0,
});

export function Builder({
  symbol,
  data,
  busy = false,
}: {
  symbol: string;
  data: OptionsResponse;
  /** `data` is the previous expiry's chain while another loads: templates wait. */
  busy?: boolean;
}) {
  const t = useT();
  const draft = useStrategies(selectDraft(symbol));
  const rate = useStrategies((s) => s.rate);
  const [applied, setApplied] = useState<{ id: string; legs: string } | null>(null);
  const [width, setWidth] = useState(1);
  const [slide, setSlide] = useState<{ first: string | null; days: number } | null>(null);
  const [nonce, setNonce] = useState(0);
  const [showSaved, setShowSaved] = useState(false);
  // Slow work in progress, so the pressed control answers at once.
  const [working, setWorking] = useState<'template' | 'refresh' | null>(null);
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  // The symbol a slow request started for: its answer is dropped when the symbol changed.
  const activeSymbol = useRef(symbol);
  useEffect(() => {
    activeSymbol.current = symbol;
  }, [symbol]);

  const legs = useMemo(() => draft?.legs ?? [], [draft]);
  const strategy = useMemo(() => draft ?? emptyStrategy(symbol), [draft, symbol]);
  const legExpiries = useMemo(
    () => [...new Set(legs.flatMap((l) => (l.expiry ? [l.expiry] : [])))].sort(),
    [legs],
  );
  const { chains, failed } = useChains(symbol, legExpiries, data, nonce);
  const spot = data.spot ?? legs.find((l) => l.strike !== undefined)?.strike ?? 0;
  const env = useMemo<PricingEnv>(() => ({ spot, rate, now }), [spot, rate, now]);
  const first = firstExpiry(strategy);
  const firstSec = first ? expirySec(first) : NaN;
  const expirySecAt = Number.isFinite(firstSec) ? firstSec : now;
  const totalDays = Math.max(1, Math.ceil((expirySecAt - now) / DAY));
  const days = slide && slide.first === first ? Math.min(slide.days, totalDays) : null;
  const firstChain = first ? chains[first] : undefined;
  const move = firstChain?.summary.expectedMove ?? data.summary.expectedMove;
  const range = useMemo(() => priceRange(strategy, env, move), [strategy, env, move]);
  const analysis = useMemo(() => expiryAnalysis(strategy, env), [strategy, env]);
  const vol = firstChain?.summary.atmIv ?? legVol(strategy);

  const farChain = async (): Promise<OptionsResponse | null> => {
    const next = data.expiries.find((e) => data.expiry !== null && e > data.expiry);
    if (!next) return null;
    return fetchOptions(symbol, next);
  };
  const applyTemplate = async (id: string) => {
    const info = TEMPLATES.find((x) => x.id === id);
    if (!info) return;
    const started = symbol;
    setWorking('template');
    try {
      const far = info.needsFarChain ? await farChain() : null;
      if (activeSymbol.current !== started) return;
      const built = buildTemplate(id, data, {
        qty: 1,
        width,
        farChain: far,
        multiplier: strategy.multiplier,
      });
      if (built.length === 0) toast(t('opt.sb.templateEmpty', { template: info.label }), 'info');
      else {
        useStrategies.getState().setLegs(symbol, built);
        setApplied({ id, legs: signature(built) });
      }
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setWorking(null);
    }
  };
  const canFar = data.expiry !== null && data.expiries.some((e) => e > (data.expiry ?? ''));

  const changeExpiry = async (leg: Leg, expiry: string) => {
    const store = useStrategies.getState();
    store.updateLeg(symbol, leg.id, { expiry });
    try {
      const chain = await fetchOptions(symbol, expiry);
      // Another change (expiry, removal, symbol) happened meanwhile: leave the leg alone.
      const cur = useStrategies
        .getState()
        .drafts[symbol.toUpperCase()]?.legs.find((l) => l.id === leg.id);
      if (activeSymbol.current !== symbol || !cur || cur.expiry !== expiry) return;
      const list = leg.kind === 'call' ? chain.calls : chain.puts;
      let best: OptionContract | undefined;
      for (const c of list)
        if (
          c.strike !== null &&
          (!best ||
            Math.abs(c.strike - (leg.strike ?? 0)) <
              Math.abs((best.strike ?? 0) - (leg.strike ?? 0)))
        )
          best = c;
      if (!best || best.strike === null) {
        toast(t('opt.sb.noChain', { expiry }), 'error');
        return;
      }
      useStrategies
        .getState()
        .updateLeg(symbol, leg.id, { strike: best.strike, ...quotePatch(best) });
    } catch {
      toast(t('opt.sb.noChain', { expiry }), 'error');
    }
  };

  /** Re-pull every price from fresh chains; hand-edited prices are replaced (stated in the toast). */
  const refresh = async () => {
    const started = symbol;
    setWorking('refresh');
    const results = await Promise.allSettled(
      legExpiries.map((e) => fetchOptions(symbol, e, undefined, { fresh: true })),
    );
    setWorking(null);
    if (activeSymbol.current !== started) return;
    const fresh: Record<string, OptionsResponse> = {};
    let bad = 0;
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') fresh[legExpiries[i]!] = r.value;
      else bad += 1;
    });
    const current = useStrategies.getState().drafts[symbol.toUpperCase()]?.legs ?? [];
    useStrategies.getState().setLegs(
      symbol,
      current.map((l) => {
        const c = l.expiry ? contractOf(fresh[l.expiry], l) : undefined;
        const m = midOf(c);
        if (!c || m === null) return l;
        return { ...l, premium: m, ...(c.iv !== null && c.iv > 0 ? { iv: c.iv } : {}) };
      }),
    );
    setNonce((n) => n + 1);
    toast(
      bad === 0
        ? t('opt.sb.refreshedAll')
        : t('opt.sb.refreshedSome', { failed: bad, total: results.length }),
      bad === 0 ? 'success' : 'info',
    );
  };

  const addStock = () => {
    const made = useStrategies
      .getState()
      .addLeg(symbol, { kind: 'stock', qty: 100, premium: spot });
    if (!made) toast(t('opt.sb.legCap', { max: MAX_LEGS }), 'error');
  };

  const pressed = applied && applied.legs === signature(legs) ? applied.id : null;
  const manyExpiries = legExpiries.length > 1;
  // The expected move of the first expiry, from its own chain.
  const summary = firstChain?.summary ?? (first === data.expiry ? data.summary : null);
  const band: [number, number] | null =
    summary && summary.lower !== null && summary.upper !== null
      ? [summary.lower, summary.upper]
      : null;
  const date = fmtExpiry(new Date((now + (days ?? 0) * DAY) * 1000).toLocaleDateString('en-CA'));

  return (
    <div className="opt-sb sx-rule" data-testid="opt-builder" aria-label={t('opt.sb.label')}>
      <div className="sx-block">
        <div className="opt-sb-pick">
          <select
            className="io-input"
            aria-label={t('opx.strategies')}
            data-testid="opt-sb-template"
            value={pressed ?? ''}
            disabled={busy || working === 'template'}
            onChange={(e) => void applyTemplate(e.target.value)}
          >
            <option value="" disabled>
              {t('opx.choose')}
            </option>
            {ORDERED.map((x) => (
              <option key={x.id} value={x.id} disabled={x.needsFarChain === true && !canFar}>
                {x.label}
              </option>
            ))}
          </select>
          {working === 'template' ? (
            <LoaderCircle size={14} className="io-spin" aria-hidden="true" />
          ) : null}
        </div>
        {legs.length === 0 ? (
          <div className="opt-sb-empty" data-testid="opt-sb-empty">
            <b>{t('opt.sb.emptyTitle')}</b>
            <span>{t('opx.empty')}</span>
          </div>
        ) : spot > 0 ? (
          <div className="opt-sb-chart io-enter">
            <PayoffChart
              strategy={strategy}
              env={env}
              range={range}
              expirySec={expirySecAt}
              sliderSec={days === null || days === 0 ? null : now + days * DAY}
              sliderDays={days ?? 0}
              breakevens={analysis.breakevens}
              band={band}
              currency={data.currency}
            />
            {first ? (
              <label className="opt-sb-date">
                <span>
                  {t('opx.valueOn')} <b className="sx-num">{date}</b>
                </span>
                <input
                  type="range"
                  className="sx-range"
                  style={{ '--at': `${((days ?? 0) / totalDays) * 100}%` } as CSSProperties}
                  min={0}
                  max={totalDays}
                  step={1}
                  value={days ?? 0}
                  aria-label={t('opt.sb.date')}
                  aria-valuetext={t('opt.sb.dateDays', { days: String(days ?? 0) })}
                  data-testid="opt-sb-slider"
                  onChange={(e) => setSlide({ first, days: Number(e.target.value) })}
                />
              </label>
            ) : null}
          </div>
        ) : (
          <p className="opt-note">{t('opt.sb.noSpot')}</p>
        )}
      </div>
      {legs.length ? (
        <SummaryChips strategy={strategy} env={env} vol={vol} currency={data.currency} />
      ) : null}
      <div className="sx-block">
        {legs.length ? (
          <ul className="opt-legs" data-testid="opt-sb-legs" aria-label={t('opt.sb.legs')}>
            {legs.map((leg) => (
              <LegRow
                key={leg.id}
                leg={leg}
                symbol={symbol}
                expiries={data.expiries}
                showExpiry={manyExpiries || (!!leg.expiry && leg.expiry !== data.expiry)}
                nowMs={now * 1000}
                chain={leg.expiry ? chains[leg.expiry] : undefined}
                unavailable={leg.expiry ? failed.has(leg.expiry) : false}
                onChange={(patch) => useStrategies.getState().updateLeg(symbol, leg.id, patch)}
                onExpiry={(e) => void changeExpiry(leg, e)}
              />
            ))}
          </ul>
        ) : null}
        <div className="opt-sb-actions">
          <button
            type="button"
            className="sx-chip"
            data-testid="opt-sb-add-stock"
            disabled={!(spot > 0)}
            onClick={addStock}
          >
            {t('opt.sb.addStock')}
          </button>
          <button
            type="button"
            className="sx-chip"
            disabled={legs.length === 0 || working === 'refresh'}
            aria-busy={working === 'refresh'}
            data-testid="opt-sb-refresh"
            onClick={() => void refresh()}
          >
            {working === 'refresh' ? (
              <LoaderCircle size={12} className="io-spin" aria-hidden="true" />
            ) : null}
            {t('opt.sb.refresh')}
          </button>
          <button
            type="button"
            className="sx-chip"
            disabled={legs.length === 0}
            data-testid="opt-sb-clear"
            onClick={() => useStrategies.getState().clear(symbol)}
          >
            {t('opt.sb.clear')}
          </button>
          <button
            type="button"
            className="sx-chip"
            aria-pressed={showSaved}
            data-testid="opt-sb-saved-toggle"
            onClick={() => setShowSaved((v) => !v)}
          >
            {t('opt.sb.saved')}
          </button>
        </div>
        <Reveal open={showSaved}>
          <SavedMenu symbol={symbol} canSave={legs.length > 0} />
        </Reveal>
      </div>
      <details className="sx-block opt-fold">
        <summary data-testid="opt-sb-settings">
          <ChevronDown size={14} aria-hidden="true" />
          {t('opt.sb.settings')}
        </summary>
        <div className="opt-sb-settings">
          <label>
            <span>{t('opt.sb.width')}</span>
            <NumField
              value={width}
              min={1}
              label={t('opt.sb.width')}
              testId="opt-sb-width"
              onCommit={(v) => setWidth(Math.max(1, Math.round(v)))}
            />
          </label>
          <label>
            <span>{t('opt.sb.multiplier')}</span>
            <NumField
              value={strategy.multiplier}
              min={1}
              label={t('opt.sb.multiplier')}
              testId="opt-sb-multiplier"
              onCommit={(v) => useStrategies.getState().setMultiplier(symbol, v)}
            />
          </label>
          <label>
            <span>{t('opt.sb.rate')}</span>
            <NumField
              value={Number((rate * 100).toFixed(3))}
              step={0.25}
              min={-5}
              label={t('opt.sb.rate')}
              testId="opt-sb-rate"
              onCommit={(v) => useStrategies.getState().setRate(v / 100)}
            />
          </label>
        </div>
      </details>
    </div>
  );
}
