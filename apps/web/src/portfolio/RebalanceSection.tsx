import { rebalance, type RebalanceLine, type RebalanceTrade } from '@tickerglass/portfolio';
import type { Valuation } from '@tickerglass/portfolio';
import { Loader2, Plus, X } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { errorMessage } from '../api/client';
import { portfolioConflict, type Portfolio, type Targets } from '../api/portfolio';
import { useT } from '../i18n';
import { useUiStore } from '../store/ui';
import { Reveal } from '../ui/Reveal';
import { toast } from '../ui/Toast';
import { UNCLASSIFIED } from './allocation';
import { compactMoney } from './AllocationTab';
import { fmtMoney, fmtQty } from './fmt';
import {
  cashInBase,
  cashUnconverted,
  draftFromSaved,
  MAX_BAND,
  MAX_TARGETS,
  parseWeights,
  rebalanceHoldings,
  seedWeights,
  weightsToText,
  type RebalanceDraft,
} from './rebalanceInputs';
import { loadPortfolios, openComposer, savePortfolio, usePortfolio } from './store';
import { useClassification } from './useClassification';

const LEVELS = ['holding', 'sector'] as const;

const pct = (v: number): string => `${(Math.round(v * 10) / 10).toFixed(1)}%`;
const signed = (v: number): string => `${v > 0 ? '+' : ''}${(Math.round(v * 10) / 10).toFixed(1)}`;
const round1 = (v: number): number => Math.round(v * 10) / 10;

/** Stable text of a targets value, for the unsaved-changes check. */
function fingerprint(t: Targets | null): string {
  if (!t) return '';
  const w = Object.keys(t.weights)
    .sort()
    .map((k) => [k, t.weights[k]]);
  return JSON.stringify([t.level, w, t.bandPct]);
}

interface Props {
  portfolio: Portfolio;
  valuation: Valuation;
}

/** Rebalance section: target weights (saved on the portfolio) and the trades that restore them. */
export function RebalanceSection({ portfolio, valuation }: Props) {
  const t = useT();
  const locale = useUiStore((s) => s.locale);
  const mode = usePortfolio((s) => s.rebalanceMode);
  const fractional = usePortfolio((s) => s.rebalanceFractional);
  const stored = usePortfolio((s) => s.rebalanceDrafts[portfolio.id]);
  const base = portfolio.baseCurrency;
  const saved = portfolio.targets;
  const listId = useId();

  // The editor state lives in the store (by portfolio) until it is saved or discarded; without
  // one the editor shows the saved targets.
  const d = useMemo(() => stored ?? draftFromSaved(saved), [stored, saved]);
  const { level, band, deposit } = d;
  const patch = (p: Partial<RebalanceDraft>) => {
    const all = usePortfolio.getState().rebalanceDrafts;
    const cur = all[portfolio.id] ?? draftFromSaved(portfolio.targets);
    usePortfolio.getState().set({ rebalanceDrafts: { ...all, [portfolio.id]: { ...cur, ...p } } });
  };
  const dropDraft = () => {
    const { [portfolio.id]: _gone, ...rest } = usePortfolio.getState().rebalanceDrafts;
    usePortfolio.getState().set({ rebalanceDrafts: rest });
  };
  const [adding, setAdding] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const symbols = useMemo(
    () => [...new Set(valuation.rows.map((r) => r.symbol))].sort(),
    [valuation.rows],
  );
  const classify = useClassification(symbols, { sector: true, type: true });
  const holdings = useMemo(
    () => rebalanceHoldings(valuation.rows, classify),
    [valuation.rows, classify],
  );
  const cash = useMemo(() => cashInBase(valuation.cash), [valuation.cash]);
  const noRate = useMemo(() => cashUnconverted(valuation.cash), [valuation.cash]);

  const fields = d.rows[level];
  const weights = useMemo(() => parseWeights(fields), [fields]);
  const sum = weights ? Object.values(weights).reduce((a, w) => a + w, 0) : 0;
  const over = sum > 100 + 1e-6;
  const bandNum = band.trim() === '' ? NaN : Number(band);
  const bandOk = Number.isFinite(bandNum) && bandNum >= 0 && bandNum <= MAX_BAND;
  const keys = Object.keys(fields);
  const tooMany = keys.length > MAX_TARGETS;
  const depositNum = Number(deposit);
  const depositOk = deposit.trim() === '' || (Number.isFinite(depositNum) && depositNum >= 0);

  const draftTargets: Targets | null =
    weights && keys.length > 0 && bandOk ? { level, weights, bandPct: bandNum } : null;
  const dirty =
    stored !== undefined &&
    (keys.length === 0
      ? saved !== null
      : fingerprint(draftTargets) !== fingerprint(saved) || !weights || !bandOk);
  const canSave = dirty && !busy && !over && !tooMany && weights !== null && bandOk;

  const nameOf = (key: string): string =>
    key === UNCLASSIFIED ? t('portfolio.alloc.unclassified') : key;
  const known = useMemo(() => {
    const set = new Set(level === 'holding' ? symbols : holdings.map((h) => h.group));
    return [...set].filter((k) => !(k in fields)).sort();
  }, [level, symbols, holdings, fields]);

  const setFields = (next: Record<string, string>) => patch({ rows: { ...d.rows, [level]: next } });

  const add = () => {
    const raw = adding.trim();
    if (!raw || raw.length > 64) return;
    const key =
      level === 'holding'
        ? raw.toUpperCase()
        : (known.find((k) => k.toLowerCase() === raw.toLowerCase()) ?? raw);
    if (key in fields || keys.length >= MAX_TARGETS) return;
    setFields({ ...fields, [key]: '' });
    setAdding('');
  };

  const useCurrent = () => {
    const seeded = seedWeights(holdings, level, cash);
    setFields(weightsToText(seeded));
  };

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      await savePortfolio(portfolio.id, { name: portfolio.name, targets: draftTargets });
      dropDraft();
      toast(t('portfolio.rebal.saved'), 'info');
    } catch (e) {
      if (portfolioConflict(e)) {
        // Keep what was typed; the next Save goes against the reloaded revision.
        patch({ stale: true });
        toast(t('portfolio.rebal.conflict'), 'error');
        void loadPortfolios();
      } else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const result = useMemo(
    () =>
      weights && bandOk
        ? rebalance({
            level,
            weights,
            bandPct: bandNum,
            mode,
            cash,
            deposit: depositOk ? depositNum || 0 : 0,
            holdings,
            fractional,
          })
        : null,
    [weights, bandOk, bandNum, level, mode, cash, depositOk, depositNum, holdings, fractional],
  );

  const money = (v: number) => fmtMoney(v, base);
  // Held symbols the plan sells outright because they have no target.
  const sold = useMemo(
    () =>
      result
        ? result.lines
            .filter((l) => !l.targeted && l.status === 'sell')
            .flatMap((l) => l.symbols)
            .sort()
        : [],
    [result],
  );
  const set = usePortfolio.getState().set;

  const openDraft = (tr: RebalanceTrade) => {
    const row = valuation.rows.find((r) => r.symbol === tr.symbol);
    openComposer(tr.side, {
      symbol: tr.symbol,
      ...(tr.shares !== null ? { quantity: String(tr.shares) } : {}),
      ...(row?.last != null ? { price: String(row.last), currency: row.currency } : {}),
    });
  };

  const statusText = (l: RebalanceLine): string | null => {
    if (l.status === 'band') return t('portfolio.rebal.inBand');
    if (l.status === 'nothing') return t('portfolio.rebal.nothing');
    if (l.status === 'hold')
      return mode === 'cash' && l.driftPct > 0.05
        ? t('portfolio.rebal.noSells')
        : t('portfolio.rebal.onTarget');
    if (l.trades.length === 0) return t('portfolio.rebal.tooSmall');
    return null;
  };

  return (
    <div className="pf-rb">
      <div className="pf-section">{t('portfolio.rebal.targets')}</div>
      <div className="pf-rb-bar">
        <div className="wl-seg pf-sort" role="group" aria-label={t('portfolio.rebal.level')}>
          {LEVELS.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={level === id}
              onClick={() => patch({ level: id })}
            >
              {t(id === 'holding' ? 'portfolio.alloc.holding' : 'portfolio.alloc.sector')}
            </button>
          ))}
        </div>
        <button type="button" className="io-btn pf-rb-small" onClick={useCurrent}>
          {t('portfolio.rebal.useCurrent')}
        </button>
      </div>

      {keys.length === 0 ? (
        <p className="pf-muted pf-note">{t('portfolio.rebal.empty')}</p>
      ) : (
        <ul className="pf-rb-targets" aria-label={t('portfolio.rebal.targets')}>
          {keys.map((k) => (
            <li key={k} className="pf-rb-target">
              <span className="pf-rb-name" title={nameOf(k)}>
                {nameOf(k)}
              </span>
              <input
                type="number"
                className="io-input pf-rb-pct"
                min={0}
                max={100}
                step={0.5}
                inputMode="decimal"
                aria-label={t('portfolio.rebal.weight', { name: nameOf(k) })}
                value={fields[k] ?? ''}
                onChange={(e) => setFields({ ...fields, [k]: e.target.value })}
              />
              <span className="pf-rb-unit">%</span>
              <button
                type="button"
                className="io-btn io-btn-danger-quiet pf-rb-x"
                aria-label={t('portfolio.rebal.remove', { name: nameOf(k) })}
                onClick={() => {
                  const next = { ...fields };
                  delete next[k];
                  setFields(next);
                }}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="pf-rb-add">
        <input
          className="io-input"
          list={listId}
          value={adding}
          maxLength={64}
          placeholder={t(
            level === 'holding'
              ? 'portfolio.rebal.addLabelHolding'
              : 'portfolio.rebal.addLabelSector',
          )}
          aria-label={t(
            level === 'holding'
              ? 'portfolio.rebal.addLabelHolding'
              : 'portfolio.rebal.addLabelSector',
          )}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <datalist id={listId}>
          {known.map((k) => (
            <option key={k} value={k} />
          ))}
        </datalist>
        <button
          type="button"
          className="io-btn pf-rb-small"
          onClick={add}
          disabled={!adding.trim()}
        >
          <Plus size={12} aria-hidden="true" />
          {t('portfolio.rebal.add')}
        </button>
      </div>

      <p
        className={`pf-note pf-rb-sum${over ? ' pf-down' : ' pf-muted'}`}
        role="status"
        data-testid="rebalance-sum"
      >
        {weights === null
          ? t('portfolio.rebal.invalid')
          : over
            ? t('portfolio.rebal.over', { sum: String(round1(sum)) })
            : tooMany
              ? t('portfolio.rebal.tooMany', { n: String(MAX_TARGETS) })
              : t('portfolio.rebal.sum', {
                  sum: String(round1(sum)),
                  cash: String(round1(Math.max(0, 100 - sum))),
                })}
      </p>

      <div className="pf-rb-opts">
        <label className="pf-alloc-limit" title={t('portfolio.rebal.bandHint')}>
          <span>{t('portfolio.rebal.band')}</span>
          <input
            type="number"
            className="io-input"
            min={0}
            max={MAX_BAND}
            step={0.5}
            inputMode="decimal"
            value={band}
            aria-invalid={!bandOk}
            onChange={(e) => patch({ band: e.target.value })}
          />
          <span>%</span>
        </label>
        <button
          type="button"
          className="io-btn io-btn-primary pf-rb-small"
          disabled={!canSave}
          onClick={() => void save()}
        >
          {busy ? <Loader2 size={12} className="io-spin" aria-hidden="true" /> : null}
          {t('portfolio.rebal.save')}
        </button>
        {dirty ? (
          <>
            <span className="pf-rb-dirty" role="status" data-testid="rebalance-unsaved">
              {t('portfolio.rebal.unsaved')}
            </span>
            <button type="button" className="io-btn pf-rb-small" onClick={dropDraft}>
              {t('portfolio.rebal.discard')}
            </button>
          </>
        ) : null}
      </div>
      <Reveal open={!!d.stale && dirty}>
        <p className="pf-note pf-down" role="status" data-testid="rebalance-stale">
          {t('portfolio.rebal.stale')}
        </p>
      </Reveal>
      <Reveal open={!!error}>
        <p className="pf-note pf-down" role="alert">
          {error}
        </p>
      </Reveal>

      <div className="pf-section">{t('portfolio.rebal.mode')}</div>
      <div className="pf-rb-bar">
        <div className="wl-seg pf-sort" role="group" aria-label={t('portfolio.rebal.mode')}>
          {(['full', 'cash'] as const).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={mode === id}
              onClick={() => set({ rebalanceMode: id })}
            >
              {t(id === 'full' ? 'portfolio.rebal.modeFull' : 'portfolio.rebal.modeCash')}
            </button>
          ))}
        </div>
      </div>
      <div className="pf-rb-opts">
        <label className="pf-alloc-limit">
          <span>{t('portfolio.rebal.deposit')}</span>
          <input
            type="number"
            className="io-input pf-rb-deposit"
            min={0}
            step="any"
            inputMode="decimal"
            value={deposit}
            aria-invalid={!depositOk}
            onChange={(e) => patch({ deposit: e.target.value })}
          />
          <span>{base}</span>
        </label>
        <label className="pf-alloc-check">
          <input
            type="checkbox"
            checked={fractional}
            onChange={(e) => set({ rebalanceFractional: e.target.checked })}
          />
          {t('portfolio.rebal.fractional')}
        </label>
      </div>

      {keys.length === 0 ? (
        <p className="pf-muted pf-note" data-testid="rebalance-notargets">
          {t('portfolio.rebal.noTargets')}
        </p>
      ) : result && result.total > 0 ? (
        <>
          <p className="pf-note pf-muted" data-testid="rebalance-summary">
            <span className="pf-money">
              {t('portfolio.rebal.summary', {
                total: compactMoney(locale, result.total, base),
                cash: money(result.cashAfter),
              })}
              {result.unsizedBuys > 0
                ? ` ${t('portfolio.rebal.unsizedIncl', { amount: money(result.unsizedBuys) })}`
                : ''}
            </span>
            {mode === 'cash' ? (
              <>
                {' · '}
                <span className="pf-money">
                  {t('portfolio.rebal.investable', { amount: money(result.investable) })}
                </span>
              </>
            ) : null}
          </p>
          <Reveal open={mode === 'full' && sold.length > 0}>
            <p className="pf-note pf-down" role="alert" data-testid="rebalance-untargeted">
              {t('portfolio.rebal.untargetedWarn', {
                n: String(sold.length),
                symbols: sold.join(', '),
              })}
            </p>
          </Reveal>
          <Reveal open={result.cashAfter < -0.005}>
            <p className="pf-note pf-down" role="alert">
              <span className="pf-money">
                {t('portfolio.rebal.overspend', { amount: money(-result.cashAfter) })}
              </span>
            </p>
          </Reveal>
          <table className="pf-inc-table pf-rb-table">
            <thead>
              <tr>
                <th>{t('portfolio.rebal.col.name')}</th>
                <th>{t('portfolio.rebal.col.now')}</th>
                <th>{t('portfolio.rebal.col.target')}</th>
                <th title={t('portfolio.rebal.col.driftHint')}>{t('portfolio.rebal.col.drift')}</th>
                <th>{t('portfolio.rebal.col.trade')}</th>
              </tr>
            </thead>
            <tbody>
              {result.lines.map((l) => {
                const note = statusText(l);
                return [
                  <tr key={l.key} data-testid="rebalance-line">
                    <th scope="row" title={nameOf(l.key)}>
                      {nameOf(l.key)}
                    </th>
                    <td>{pct(l.currentPct)}</td>
                    <td title={l.targeted ? undefined : t('portfolio.rebal.untargeted')}>
                      {pct(l.targetPct)}
                    </td>
                    <td>{signed(l.driftPct)}</td>
                    <td className="pf-money">
                      {l.planned === 0
                        ? '–'
                        : `${l.planned > 0 ? '+' : '−'}${compactMoney(locale, Math.abs(l.planned), base)}`}
                    </td>
                  </tr>,
                  ...l.trades.map((tr) => (
                    <tr key={`${l.key}:${tr.symbol}:${tr.side}`} className="pf-rb-trade">
                      <td colSpan={4}>
                        <span className={tr.side === 'buy' ? 'pf-up' : 'pf-down'}>
                          {t(tr.side === 'buy' ? 'portfolio.rebal.buy' : 'portfolio.rebal.sell')}
                        </span>{' '}
                        <span className="pf-money">
                          {tr.shares !== null ? fmtQty(tr.shares) : money(tr.amount)}
                        </span>{' '}
                        {tr.symbol}
                        {tr.shares !== null ? (
                          <span className="pf-muted pf-money"> ({money(tr.amount)})</span>
                        ) : (
                          <span className="pf-muted"> {t('portfolio.rebal.noShares')}</span>
                        )}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="io-btn pf-rb-small"
                          title={t('portfolio.rebal.draftTitle')}
                          aria-label={`${t('portfolio.rebal.draft')} ${t(tr.side === 'buy' ? 'portfolio.rebal.buy' : 'portfolio.rebal.sell')} ${tr.symbol}`}
                          onClick={() => openDraft(tr)}
                        >
                          {t('portfolio.rebal.draft')}
                        </button>
                      </td>
                    </tr>
                  )),
                  note ? (
                    <tr key={`${l.key}:note`} className="pf-rb-trade">
                      <td colSpan={5} className="pf-muted">
                        {note}
                      </td>
                    </tr>
                  ) : null,
                ];
              })}
            </tbody>
          </table>
          {Math.abs(result.roundingLeftover) >= 0.005 ? (
            <p className="pf-note pf-muted">
              <span className="pf-money">
                {t('portfolio.rebal.leftover', { amount: money(result.roundingLeftover) })}
              </span>
            </p>
          ) : null}
          {noRate.length > 0 ? (
            <p className="pf-note pf-muted">
              {t('portfolio.rebal.cashNoRate', { currencies: noRate.join(', ') })}
            </p>
          ) : null}
          {result.unpriced.length > 0 ? (
            <p className="pf-note pf-muted">
              {t('portfolio.rebal.unpriced', {
                n: String(result.unpriced.length),
                symbols: result.unpriced.join(', '),
              })}
            </p>
          ) : null}
        </>
      ) : null}
      <p className="pf-muted pf-note">{t('portfolio.rebal.hint')}</p>
    </div>
  );
}
