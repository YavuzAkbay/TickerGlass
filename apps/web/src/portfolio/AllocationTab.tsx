import type { Valuation } from '@tickerglass/portfolio';
import { AlertTriangle, PieChart } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useUiStore } from '../store/ui';
import type { Portfolio, Transaction } from '../api/portfolio';
import { useT } from '../i18n';
import type { MessageKey } from '../i18n/en';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Reveal } from '../ui/Reveal';
import {
  allocate,
  CASH,
  collapseTop,
  COUNTRY_CRYPTO,
  COUNTRY_OTHER,
  concentrationWarnings,
  DIMENSIONS,
  OTHER,
  UNCLASSIFIED,
  type Dimension,
  type Slice,
} from './allocation';
import { Donut } from './Donut';
import { fmtMoney, fmtWeight } from './fmt';
import { usePortfolio } from './store';
import { useClassification } from './useClassification';

const PALETTE = [
  'hsl(232 70% 72%)',
  'hsl(160 55% 55%)',
  'hsl(38 85% 62%)',
  'hsl(335 65% 68%)',
  'hsl(195 70% 58%)',
  'hsl(270 55% 70%)',
  'hsl(95 45% 58%)',
  'hsl(15 75% 64%)',
];
const MUTED = 'var(--faint)';

const DIM_KEY = {
  holding: 'portfolio.alloc.holding',
  sector: 'portfolio.alloc.sector',
  industry: 'portfolio.alloc.industry',
  country: 'portfolio.alloc.country',
  currency: 'portfolio.alloc.currency',
  assetClass: 'portfolio.alloc.assetClass',
} as const satisfies Record<Dimension, string>;

/** Region name in the UI language; the code itself when the runtime does not know it. */
function regionName(locale: string, code: string): string {
  try {
    return new Intl.DisplayNames([locale, 'en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Compact money for the donut hole ($23.4K); falls back to the plain format. */
export function compactMoney(locale: string, v: number, currency: string): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(v);
  } catch {
    return fmtMoney(v, currency);
  }
}

function colorOf(key: string, i: number): string {
  return key === OTHER || key === UNCLASSIFIED || key === CASH ? MUTED : (PALETTE[i % 8] ?? MUTED);
}

/** A percent field (0 to 100): commits on blur or Enter, Escape puts the saved value back. */
export function LimitInput({
  label,
  value,
  onCommit,
  step = 1,
}: {
  label: string;
  value: number;
  onCommit: (v: number) => void;
  step?: number;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft.trim() !== '') {
      const n = Number(draft);
      if (Number.isFinite(n) && n >= 0 && n <= 100) onCommit(n);
    }
    setDraft(null);
  };
  return (
    <label className="pf-alloc-limit">
      <span>{label}</span>
      <input
        type="number"
        className="io-input"
        min={0}
        max={100}
        step={step}
        inputMode="decimal"
        value={draft ?? String(value)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          } else if (e.key === 'Escape' && draft !== null) {
            e.preventDefault();
            e.stopPropagation();
            setDraft(null);
          }
        }}
      />
      <span>%</span>
    </label>
  );
}

interface Props {
  portfolio: Portfolio;
  transactions: readonly Transaction[];
  valuation: Valuation;
}

export function AllocationTab({ portfolio, transactions, valuation }: Props) {
  const t = useT();
  const locale = useUiStore((s) => s.locale);
  const base = portfolio.baseCurrency;
  const dim = usePortfolio((s) => s.allocDimension);
  const includeCash = usePortfolio((s) => s.allocIncludeCash);
  const holdingPct = usePortfolio((s) => s.holdingLimitPct);
  const sectorPct = usePortfolio((s) => s.sectorLimitPct);
  const symbols = useMemo(
    () => [...new Set(valuation.rows.map((r) => r.symbol))].sort(),
    [valuation.rows],
  );
  const classify = useClassification(symbols, {
    sector: dim === 'sector' || dim === 'industry' || sectorPct > 0,
    industry: dim === 'industry',
    type: dim === 'country' || dim === 'assetClass',
  });

  const alloc = useMemo(
    () => allocate(valuation.rows, valuation.cash, classify, dim, { includeCash }),
    [valuation.rows, valuation.cash, classify, dim, includeCash],
  );
  const slices = useMemo(() => collapseTop(alloc.slices, 8), [alloc.slices]);
  const warnings = useMemo(
    () =>
      concentrationWarnings(valuation.rows, valuation.cash, classify, {
        holdingPct,
        sectorPct,
      }),
    [valuation.rows, valuation.cash, classify, holdingPct, sectorPct],
  );
  const set = usePortfolio.getState().set;

  if (transactions.length === 0)
    return (
      <PanelEmpty
        icon={PieChart}
        title={t('portfolio.alloc.empty.title')}
        text={t('portfolio.alloc.empty.text')}
      />
    );

  const colors = slices.map((s, i) => colorOf(s.key, i));
  const unclassified = alloc.slices.find((s) => s.key === UNCLASSIFIED);

  const sliceName = (s: Slice): string => {
    if (s.key === OTHER) return t('portfolio.alloc.other');
    if (s.key === UNCLASSIFIED) return t('portfolio.alloc.unclassified');
    if (s.key === CASH) return t('portfolio.alloc.cashLabel');
    if (dim === 'assetClass') return t(`portfolio.alloc.class.${s.key}` as MessageKey);
    if (dim === 'country') {
      if (s.key === COUNTRY_CRYPTO) return t('portfolio.alloc.countryCrypto');
      if (s.key === COUNTRY_OTHER) return t('portfolio.alloc.countryOther');
      return regionName(locale, s.key);
    }
    return s.label;
  };

  return (
    <div className="pf-alloc">
      <Reveal open={warnings.length > 0}>
        <ul className="pf-alloc-warn" aria-label={t('portfolio.alloc.warnings')} role="status">
          {warnings.map((w) => (
            <li key={`${w.kind}-${w.key}`}>
              <AlertTriangle size={13} aria-hidden="true" />
              <span>
                {t(
                  w.kind === 'holding'
                    ? 'portfolio.alloc.warnHolding'
                    : 'portfolio.alloc.warnSector',
                  {
                    name: w.label,
                    weight: fmtWeight(w.weight),
                    limit: String(w.threshold),
                  },
                )}
              </span>
            </li>
          ))}
        </ul>
      </Reveal>

      <div className="pf-alloc-opts">
        <select
          className="io-input pf-sel pf-alloc-dim"
          aria-label={t('portfolio.alloc.group')}
          value={dim}
          onChange={(e) => set({ allocDimension: e.target.value as Dimension })}
        >
          {DIMENSIONS.map((id) => (
            <option key={id} value={id}>
              {t(DIM_KEY[id])}
            </option>
          ))}
        </select>
        <label className="pf-alloc-check">
          <input
            type="checkbox"
            checked={includeCash}
            onChange={(e) => set({ allocIncludeCash: e.target.checked })}
          />
          {t('portfolio.alloc.cash')}
        </label>
      </div>
      <Reveal open={dim === 'country'}>
        <p className="pf-muted pf-note" title={t('portfolio.alloc.countryHint')}>
          {t('portfolio.alloc.listing')}: {t('portfolio.alloc.countryHint')}
        </p>
      </Reveal>

      {slices.length === 0 ? (
        <PanelEmpty
          icon={PieChart}
          title={t('portfolio.alloc.none.title')}
          text={t('portfolio.alloc.none.text')}
        />
      ) : (
        <>
          <Donut slices={slices} colors={colors}>
            <span className="pf-donut-label">{t('portfolio.alloc.total')}</span>
            <span className="pf-money pf-donut-total" title={fmtMoney(alloc.total, base)}>
              {compactMoney(locale, alloc.total, base)}
            </span>
          </Donut>
          <ul key={dim} className="pf-alloc-list io-enter" aria-label={t(DIM_KEY[dim])}>
            {slices.map((s, i) => (
              <li
                key={s.key}
                className="pf-alloc-item"
                title={s.symbols.length > 1 ? s.symbols.join(', ') : undefined}
              >
                <span
                  className="pf-alloc-dot"
                  style={{ background: colors[i] }}
                  aria-hidden="true"
                />
                <span className="pf-alloc-name">{sliceName(s)}</span>
                <span className="pf-alloc-pct">{fmtWeight(s.weight)}</span>
                <span className="pf-alloc-amt pf-money">{fmtMoney(s.value, base)}</span>
                <span className="pf-alloc-bar" aria-hidden="true">
                  <span
                    style={{ width: `${(s.weight * 100).toFixed(2)}%`, background: colors[i] }}
                  />
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {unclassified && dim !== 'holding' && dim !== 'currency' ? (
        <p className="pf-muted pf-note">
          {t('portfolio.alloc.unclassifiedNote', { n: String(unclassified.symbols.length) })}
        </p>
      ) : null}
      {alloc.excluded > 0 ? (
        <p className="pf-muted pf-note">
          {t('portfolio.alloc.excluded', { n: String(alloc.excluded) })}
        </p>
      ) : null}
      {alloc.shorts > 0 ? (
        <p className="pf-muted pf-note">
          {t('portfolio.alloc.shorts', { n: String(alloc.shorts) })}
        </p>
      ) : null}
      {alloc.negativeCash > 0 ? (
        <p className="pf-muted pf-note">{t('portfolio.alloc.negativeCash')}</p>
      ) : null}

      <div className="pf-section">{t('portfolio.alloc.limits')}</div>
      <div className="pf-alloc-limits">
        <LimitInput
          label={t('portfolio.alloc.limitHolding')}
          value={holdingPct}
          onCommit={(v) => set({ holdingLimitPct: v })}
        />
        <LimitInput
          label={t('portfolio.alloc.limitSector')}
          value={sectorPct}
          onCommit={(v) => set({ sectorLimitPct: v })}
        />
      </div>
      <p className="pf-muted pf-note">{t('portfolio.alloc.limitsHint')}</p>
    </div>
  );
}
