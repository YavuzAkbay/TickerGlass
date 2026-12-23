/** Options strategy builder: legs, summary figures and the payoff chart (roadmap v4 D7a). */
import { LoaderCircle, Sigma } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { errorMessage } from '../../api/client';
import { commands } from '../../commands/registry';
import { useT } from '../../i18n';
import { fmtPrice, fmtSigned, isNum } from '../../sidebar/format';
import { Reveal } from '../../ui/Reveal';
import { toast } from '../../ui/Toast';
import { PanelEmpty } from '../../ui/PanelEmpty';
import { fetchOptions, type OptionContract, type OptionsResponse } from '../api';
import { DASH, expiryOption, fmtIv, fmtStrike } from '../chain';
import { PayoffChart } from './PayoffChart';
import {
  expiryAnalysis,
  expirySec,
  firstExpiry,
  netCost,
  netGreeks,
  priceRange,
  probProfit,
} from './payoff';
import { MAX_LEGS, MAX_SAVED, selectDraft, type LegPatch, useStrategies } from './store';
import { buildTemplate, TEMPLATES } from './templates';
import { DEFAULT_MULTIPLIER, type Leg, type PricingEnv, type Strategy } from './types';

const DAY = 86_400;

/** Premium and iv of a contract; without a quote the premium is 0 (marked "no quote") and the iv is cleared. */
export function quotePatch(c: OptionContract | undefined | null): LegPatch {
  const m = midOf(c);
  return {
    premium: m ?? 0,
    iv: m !== null && c && c.iv !== null && c.iv > 0 ? c.iv : undefined,
  };
}

/** Mid of a contract; falls back to the last trade; null without either. */
export function midOf(c: OptionContract | undefined | null): number | null {
  if (!c) return null;
  const pos = (v: number | null): v is number => isNum(v) && v > 0;
  if (pos(c.bid) && pos(c.ask)) return (c.bid + c.ask) / 2;
  return pos(c.last) ? c.last : null;
}

const contractOf = (chain: OptionsResponse | undefined, leg: Leg): OptionContract | undefined =>
  (leg.kind === 'call' ? chain?.calls : chain?.puts)?.find((c) => c.strike === leg.strike);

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

function Chip({
  id,
  label,
  value,
  note,
  tone,
}: {
  id: string;
  label: string;
  value: ReactNode;
  note?: string;
  tone?: 'up' | 'down';
}) {
  return (
    <div className="opt-sum-cell" data-testid={`opt-sb-${id}`}>
      <dt>{label}</dt>
      <dd className={tone ? `opt-tone-${tone}` : undefined}>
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

/** Numeric field that commits on blur or Enter (so typing "1." is not rewritten). */
function NumField({
  value,
  onCommit,
  label,
  step = 1,
  min = 0,
  testId,
  className = 'opt-sb-num',
}: {
  value: number;
  onCommit: (v: number) => void;
  label: string;
  step?: number;
  min?: number;
  testId: string;
  className?: string;
}) {
  const commit = (el: HTMLInputElement) => {
    const v = Number(el.value);
    if (el.value !== '' && Number.isFinite(v) && v >= min && v !== value) onCommit(v);
    else el.value = String(value);
  };
  return (
    <input
      key={value}
      type="number"
      className={`io-input ${className}`}
      aria-label={label}
      title={label}
      data-testid={testId}
      defaultValue={value}
      step={step}
      min={min}
      onBlur={(e) => commit(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit(e.currentTarget);
      }}
    />
  );
}

function LegRow({
  leg,
  symbol,
  expiries,
  nowMs,
  chain,
  unavailable,
  onChange,
  onExpiry,
}: {
  leg: Leg;
  symbol: string;
  expiries: readonly string[];
  nowMs: number;
  chain: OptionsResponse | undefined;
  /** The chain of the leg's expiry could not be loaded. */
  unavailable: boolean;
  onChange: (patch: LegPatch) => void;
  onExpiry: (expiry: string) => void;
}) {
  const t = useT();
  const stock = leg.kind === 'stock';
  const strikes = useMemo(() => {
    const set = new Set<number>(leg.strike !== undefined ? [leg.strike] : []);
    for (const c of (leg.kind === 'call' ? chain?.calls : chain?.puts) ?? [])
      if (c.strike !== null) set.add(c.strike);
    return [...set].sort((a, b) => a - b);
  }, [chain, leg.kind, leg.strike]);
  const mid = midOf(contractOf(chain, leg));
  const pickStrike = (strike: number) => {
    const c = (leg.kind === 'call' ? chain?.calls : chain?.puts)?.find((x) => x.strike === strike);
    onChange({ strike, ...quotePatch(c) });
  };
  const typeLabel = stock
    ? t('opt.leg.stock')
    : t(leg.kind === 'call' ? 'opt.side.calls' : 'opt.side.puts').replace(/s$/, '');
  const legExpiries =
    leg.expiry && !expiries.includes(leg.expiry) ? [leg.expiry, ...expiries] : expiries;
  return (
    <tr className="io-enter" data-testid="opt-sb-leg" data-leg={leg.id}>
      <td className="opt-sb-c-side">
        <button
          type="button"
          className="opt-chip opt-sb-side"
          aria-pressed={leg.qty > 0}
          aria-label={t('opt.sb.col.side')}
          data-testid="opt-sb-side"
          onClick={() => onChange({ qty: -leg.qty })}
        >
          {leg.qty > 0 ? t('opt.sb.buy') : t('opt.sb.sell')}
        </button>
      </td>
      <td className="opt-sb-c-qty">
        <NumField
          value={Math.abs(leg.qty)}
          min={1}
          label={t('opt.sb.col.qty')}
          testId="opt-sb-qty"
          onCommit={(v) => onChange({ qty: Math.round(v) * Math.sign(leg.qty) })}
        />
      </td>
      <td className="opt-sb-type opt-sb-c-type">{typeLabel}</td>
      <td className="opt-sb-c-expiry">
        {stock ? (
          DASH
        ) : (
          <select
            className="io-input opt-sb-sel"
            aria-label={t('opt.sb.col.expiry')}
            data-testid="opt-sb-expiry"
            value={leg.expiry ?? ''}
            onChange={(e) => onExpiry(e.target.value)}
          >
            {legExpiries.map((d) => (
              <option key={d} value={d}>
                {expiryOption(d, nowMs)}
              </option>
            ))}
          </select>
        )}
        {unavailable ? (
          <div className="opt-sb-warn" data-testid="opt-sb-unavailable">
            {t('opt.sb.chainUnavailable')}
          </div>
        ) : null}
      </td>
      <td className="opt-sb-c-strike">
        {stock ? (
          DASH
        ) : (
          <select
            className="io-input opt-sb-sel"
            aria-label={t('opt.sb.col.strike')}
            data-testid="opt-sb-strike"
            value={leg.strike ?? ''}
            onChange={(e) => pickStrike(Number(e.target.value))}
          >
            {strikes.map((k) => (
              <option key={k} value={k}>
                {fmtStrike(k)}
              </option>
            ))}
          </select>
        )}
      </td>
      <td className="opt-sb-prem opt-sb-c-prem">
        <NumField
          value={Number(leg.premium.toFixed(4))}
          step={0.01}
          label={`${t('opt.sb.col.premium')} ${symbol}`}
          testId="opt-sb-premium"
          onCommit={(v) => onChange({ premium: v })}
        />
        {!stock && mid !== null ? (
          <button
            type="button"
            className="opt-chip opt-sb-mid"
            title={t('opt.sb.midTitle')}
            data-testid="opt-sb-mid"
            onClick={() => onChange({ premium: mid })}
          >
            {t('opt.sb.mid')}
          </button>
        ) : null}
        {!stock && leg.premium === 0 ? (
          <span className="opt-noquote" data-testid="opt-sb-noquote">
            {t('opt.sb.noQuote')}
          </span>
        ) : null}
      </td>
      <td className="opt-sb-iv opt-sb-c-iv">{stock ? DASH : fmtIv(leg.iv)}</td>
      <td className="opt-sb-c-rm">
        <button
          type="button"
          className="opt-chip opt-sb-rm"
          aria-label={t('opt.sb.remove')}
          title={t('opt.sb.remove')}
          data-testid="opt-sb-remove"
          onClick={() => useStrategies.getState().removeLeg(symbol, leg.id)}
        >
          ×
        </button>
      </td>
    </tr>
  );
}

/** Save, load, rename and delete strategies; those of `symbol` first. */
export function SavedMenu({ symbol, canSave }: { symbol: string; canSave: boolean }) {
  const t = useT();
  const saved = useStrategies((s) => s.saved);
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const sorted = useMemo(() => {
    const same = (s: Strategy) => s.symbol.toUpperCase() === symbol.toUpperCase();
    return [...saved].reverse().sort((a, b) => Number(same(b)) - Number(same(a)));
  }, [saved, symbol]);
  return (
    <div className="opt-sb-saved" data-testid="opt-sb-saved">
      <div className="opt-sb-save">
        <input
          className="io-input opt-sb-name"
          aria-label={t('opt.sb.name')}
          placeholder={t('opt.sb.name')}
          data-testid="opt-sb-name"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          type="button"
          className="io-btn"
          disabled={!canSave}
          data-testid="opt-sb-save"
          onClick={() => {
            const saved = useStrategies.getState().save(symbol, name);
            if (!saved) return;
            setName('');
            if (saved.dropped) toast(t('opt.sb.savedCap', { max: MAX_SAVED }), 'info');
          }}
        >
          {t('opt.sb.save')}
        </button>
      </div>
      <Reveal open={sorted.length === 0}>
        <p className="opt-note">{t('opt.sb.savedEmpty')}</p>
      </Reveal>
      <ul className="opt-sb-list">
        {sorted.map((s) => (
          <li key={s.id} className="io-enter" data-testid="opt-sb-saved-item">
            {renaming === s.id ? (
              <input
                className="io-input opt-sb-name"
                aria-label={t('opt.sb.renameNamed', { name: s.name })}
                value={draft}
                maxLength={80}
                autoFocus
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => {
                  useStrategies.getState().rename(s.id, draft);
                  setRenaming(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  else if (e.key === 'Escape') setRenaming(null);
                }}
              />
            ) : (
              <span className="opt-sb-saved-name">
                {s.name} <span className="opt-sb-saved-sym">{s.symbol}</span>
              </span>
            )}
            <button
              type="button"
              className="opt-chip"
              aria-label={t('opt.sb.loadNamed', { name: s.name })}
              title={
                s.symbol.toUpperCase() === symbol.toUpperCase()
                  ? undefined
                  : t('opt.sb.loadOther', { symbol: s.symbol })
              }
              onClick={() => {
                const loaded = useStrategies.getState().load(s.id);
                if (!loaded) return;
                if (loaded.symbol.toUpperCase() !== symbol.toUpperCase())
                  commands.execute('chart.setSymbol', loaded.symbol);
                toast(t('opt.sb.loaded', { name: loaded.name }), 'success');
              }}
            >
              {t('opt.sb.load')}
            </button>
            <button
              type="button"
              className="opt-chip"
              aria-label={t('opt.sb.renameNamed', { name: s.name })}
              onClick={() => {
                setRenaming(s.id);
                setDraft(s.name);
              }}
            >
              {t('opt.sb.rename')}
            </button>
            <button
              type="button"
              className="opt-chip"
              aria-label={t('opt.sb.deleteNamed', { name: s.name })}
              onClick={() => useStrategies.getState().deleteSaved(s.id)}
            >
              {t('opt.sb.delete')}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const money = (v: number): string => fmtPrice(v, 2);
const num = (v: number, d = 2): string => fmtSigned(v, d);

/** The summary figures of the strategy (an exported pure view, so it renders without chains). */
export function SummaryChips({
  strategy,
  env,
  vol,
}: {
  strategy: Strategy;
  env: PricingEnv;
  vol: number | null;
}) {
  const t = useT();
  const analysis = useMemo(() => expiryAnalysis(strategy, env), [strategy, env]);
  const greeks = useMemo(() => netGreeks(strategy, env), [strategy, env]);
  const cost = netCost(strategy);
  const pop = vol !== null ? probProfit(strategy, env, vol) : null;
  const approx = analysis.approx ? t('opt.sb.approx') : undefined;
  const bound = (v: number | 'unlimited', loss = false) =>
    v === 'unlimited' ? t('opt.sb.unlimited') : num(loss ? -Math.abs(v) : Math.abs(v));
  const even = Math.abs(cost) < 0.005;
  return (
    <dl
      className="opt-sum opt-sb-sum"
      aria-label={t('opt.sb.sum.label')}
      data-testid="opt-sb-summary"
    >
      <Chip
        id="cost"
        label={t(even ? 'opt.sb.even' : cost > 0 ? 'opt.sb.sum.debit' : 'opt.sb.sum.credit')}
        value={money(Math.abs(cost))}
      />
      <Chip
        id="maxProfit"
        label={t('opt.sb.sum.maxProfit')}
        value={bound(analysis.maxProfit)}
        tone="up"
        {...(approx ? { note: approx } : {})}
      />
      <Chip
        id="maxLoss"
        label={t('opt.sb.sum.maxLoss')}
        value={bound(analysis.maxLoss, true)}
        tone="down"
        {...(approx ? { note: approx } : {})}
      />
      <Chip
        id="breakevens"
        label={t('opt.sb.sum.breakevens')}
        value={
          analysis.breakevens.length
            ? analysis.breakevens.map((b) => fmtPrice(b, 2)).join(' · ')
            : t('opt.sb.none')
        }
        {...(approx ? { note: approx } : {})}
      />
      <Chip
        id="pop"
        label={t('opt.sb.sum.pop')}
        value={pop === null ? DASH : `${fmtPrice(pop * 100, 0)}%`}
        note={t('opt.sb.approx')}
      />
      <Chip id="delta" label={t('opt.sb.sum.delta')} value={num(greeks.delta)} />
      <Chip id="gamma" label={t('opt.sb.sum.gamma')} value={num(greeks.gamma, 3)} />
      <Chip id="theta" label={t('opt.sb.sum.theta')} value={num(greeks.theta)} />
      <Chip id="vega" label={t('opt.sb.sum.vega')} value={num(greeks.vega)} />
    </dl>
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

export function Builder({ symbol, data }: { symbol: string; data: OptionsResponse }) {
  const t = useT();
  const draft = useStrategies(selectDraft(symbol));
  const rate = useStrategies((s) => s.rate);
  const [templateId, setTemplateId] = useState('');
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
    setTemplateId('');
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
      else useStrategies.getState().setLegs(symbol, built);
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

  const toolbar = (
    <div className="opt-tools opt-sb-tools">
      <select
        className="io-input opt-select"
        aria-label={t('opt.sb.template')}
        data-testid="opt-sb-template"
        value={templateId}
        aria-busy={working === 'template'}
        disabled={working === 'template'}
        onChange={(e) => void applyTemplate(e.target.value)}
      >
        <option value="">{t('opt.sb.templatePick')}</option>
        {TEMPLATES.map((x) => (
          <option key={x.id} value={x.id} disabled={x.needsFarChain === true && !canFar}>
            {x.label}
          </option>
        ))}
      </select>
      <NumField
        value={width}
        min={1}
        label={t('opt.sb.width')}
        testId="opt-sb-width"
        onCommit={(v) => setWidth(Math.max(1, Math.round(v)))}
      />
      <button
        type="button"
        className="opt-chip"
        data-testid="opt-sb-add-stock"
        disabled={!(spot > 0)}
        onClick={addStock}
      >
        {t('opt.sb.addStock')}
      </button>
      <button
        type="button"
        className="opt-chip"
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
        className="opt-chip"
        disabled={legs.length === 0}
        data-testid="opt-sb-clear"
        onClick={() => useStrategies.getState().clear(symbol)}
      >
        {t('opt.sb.clear')}
      </button>
      <button
        type="button"
        className="opt-chip"
        aria-pressed={showSaved}
        data-testid="opt-sb-saved-toggle"
        onClick={() => setShowSaved((v) => !v)}
      >
        {t('opt.sb.saved')}
      </button>
    </div>
  );

  return (
    <div className="opt-sb" data-testid="opt-builder" aria-label={t('opt.sb.label')}>
      {toolbar}
      <Reveal open={showSaved}>
        <SavedMenu symbol={symbol} canSave={legs.length > 0} />
      </Reveal>
      {legs.length === 0 ? (
        <PanelEmpty
          icon={Sigma}
          title={t('opt.sb.emptyTitle')}
          text={t('opt.sb.empty')}
          testId="opt-sb-empty"
        />
      ) : (
        <div className="opt-sb-result io-enter">
          <SummaryChips strategy={strategy} env={env} vol={vol} />
          {spot > 0 ? (
            <>
              <PayoffChart
                strategy={strategy}
                env={env}
                range={range}
                expirySec={expirySecAt}
                sliderSec={days === null ? null : now + days * DAY}
                sliderDays={days ?? 0}
                breakevens={analysis.breakevens}
              />
              {first ? (
                <label className="opt-sb-date">
                  <span>{t('opt.sb.date')}</span>
                  <input
                    type="range"
                    min={0}
                    max={totalDays}
                    step={1}
                    value={days ?? 0}
                    aria-label={t('opt.sb.date')}
                    aria-valuetext={t('opt.sb.dateDays', { days: String(days ?? 0) })}
                    data-testid="opt-sb-slider"
                    onChange={(e) => setSlide({ first, days: Number(e.target.value) })}
                  />
                  <output>{t('opt.sb.dateDays', { days: String(days ?? 0) })}</output>
                </label>
              ) : null}
            </>
          ) : (
            <p className="opt-note">{t('opt.sb.noSpot')}</p>
          )}
          <div className="opt-scroll">
            <table
              className="opt-table opt-sb-legs"
              data-testid="opt-sb-legs"
              aria-label={t('opt.sb.legs')}
            >
              <thead>
                <tr>
                  {(
                    [
                      'opt.sb.col.side',
                      'opt.sb.col.qty',
                      'opt.sb.col.type',
                      'opt.sb.col.expiry',
                      'opt.sb.col.strike',
                      'opt.sb.col.premium',
                      'opt.sb.col.iv',
                    ] as const
                  ).map((k) => (
                    <th key={k} scope="col">
                      {t(k)}
                    </th>
                  ))}
                  <th scope="col" aria-hidden="true" />
                </tr>
              </thead>
              <tbody>
                {legs.map((leg) => (
                  <LegRow
                    key={leg.id}
                    leg={leg}
                    symbol={symbol}
                    expiries={data.expiries}
                    nowMs={now * 1000}
                    chain={leg.expiry ? chains[leg.expiry] : undefined}
                    unavailable={leg.expiry ? failed.has(leg.expiry) : false}
                    onChange={(patch) => useStrategies.getState().updateLeg(symbol, leg.id, patch)}
                    onExpiry={(e) => void changeExpiry(leg, e)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <div className="opt-sb-settings" aria-label={t('opt.sb.settings')}>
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
    </div>
  );
}
