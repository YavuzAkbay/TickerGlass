/** Beside the holdings: what moved the portfolio today and how it splits by sector. */
import type { RebalanceResult, Valuation, ValuationRow } from '@tickerglass/portfolio';
import { useMemo, useState } from 'react';
import type { Portfolio } from '../api/portfolio';
import { commands } from '../commands/registry';
import { useT } from '../i18n';
import { DivergingBar } from '../ui/DivergingBar';
import { Gauge } from '../ui/Gauge';
import { useStableOrder } from '../ui/useStableOrder';
import { allocate, UNCLASSIFIED, type Classify } from './allocation';
import { fmtMoneySigned, fmtWeight, moneyDigits, tone } from './fmt';
import { movers, type Mover } from './movers';
import { usePortfolio } from './store';

const keyOf = (m: Mover) => m.symbol;

export function Movers({ rows, base }: { rows: readonly ValuationRow[]; base: string }) {
  const t = useT();
  const privacy = usePortfolio((s) => s.privacy);
  const [held, setHeld] = useState(false);
  const all = useMemo(() => movers(rows), [rows]);
  const shown = useStableOrder(all, keyOf, { frozen: held });
  const max = Math.max(0, ...all.map((m) => Math.abs(m.value)));
  const digits = moneyDigits(base);
  return (
    <section className="sx-block" data-testid="pf-movers">
      <div className="sx-head">
        <h3>{t('pfx.movers')}</h3>
      </div>
      {shown.length === 0 ? (
        <p className="sx-hint">{t('pfx.noMovers')}</p>
      ) : (
        <div
          onPointerEnter={() => setHeld(true)}
          onPointerLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
        >
          {shown.map((m) => (
            <button
              key={m.symbol}
              type="button"
              className="sx-bar pf-mover"
              // The amount stays out of the name while amounts are hidden.
              {...(privacy ? { 'aria-label': t('pfx.openChart', { symbol: m.symbol }) } : {})}
              onClick={() => commands.execute('chart.setSymbol', m.symbol)}
            >
              <b>{m.symbol}</b>
              <DivergingBar value={m.value} max={max} />
              <span className={`sx-num pf-money ${tone(m.value, digits)}`}>
                {fmtMoneySigned(m.value, base)}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

interface SectorProps {
  portfolio: Portfolio;
  valuation: Valuation;
  classify: Classify;
  /** The plan of the saved targets, to show sector targets when those are what is saved. */
  plan: RebalanceResult | null;
}

export function Sectors({ portfolio, valuation, classify, plan }: SectorProps) {
  const t = useT();
  const targeted = portfolio.targets?.level === 'sector' && plan ? plan : null;
  const slices = useMemo(() => {
    if (targeted)
      return targeted.lines.map((l) => ({
        key: l.key,
        weight: l.currentPct / 100,
        target: l.targetPct,
      }));
    return allocate(valuation.rows, valuation.cash, classify, 'sector', {
      includeCash: false,
    }).slices.map((s) => ({ key: s.key, weight: s.weight, target: null }));
  }, [targeted, valuation.rows, valuation.cash, classify]);
  if (!slices.length) return null;
  return (
    <section className="sx-block" data-testid="pf-sectors">
      <div className="sx-head">
        <h3>{t('pfx.sectors')}</h3>
        <span className="sx-hint">{t(targeted ? 'pfx.ofTotal' : 'pfx.ofHoldings')}</span>
      </div>
      <ul className="pf-sectors">
        {slices.map((s) => {
          const name = s.key === UNCLASSIFIED ? t('portfolio.alloc.unclassified') : s.key;
          const pct = fmtWeight(s.weight);
          return (
            <li key={s.key}>
              <span>{name}</span>
              <span className="sx-num">{pct}</span>
              {s.target === null ? (
                <span className="pf-wbar" aria-hidden="true">
                  <i style={{ width: `${Math.min(100, s.weight * 100)}%` }} />
                </span>
              ) : (
                <Gauge
                  lo={s.target - 6}
                  hi={s.target + 6}
                  value={s.weight * 100}
                  mark={s.target}
                  label={t('pfx.weightTarget', { weight: pct, target: fmtWeight(s.target / 100) })}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
