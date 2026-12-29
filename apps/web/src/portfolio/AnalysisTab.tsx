import type { HistoricalFx, Ledger, Valuation } from '@tickerglass/portfolio';
import type { Portfolio, Transaction } from '../api/portfolio';
import { useT } from '../i18n';
import { AllocationTab } from './AllocationTab';
import { Correlation } from './Correlation';
import { GainsSection } from './GainsSection';
import { RebalanceSection } from './RebalanceSection';
import type { FxHistoryState } from './useValuation';
import { ANALYSIS_SECTIONS, usePortfolio, type AnalysisSection } from './store';

const SECTION_KEY = {
  allocation: 'portfolio.analysis.allocation',
  correlation: 'portfolio.corr.title',
  rebalance: 'portfolio.analysis.rebalance',
  gains: 'portfolio.analysis.gains',
} as const satisfies Record<AnalysisSection, string>;

interface Props {
  portfolio: Portfolio;
  transactions: readonly Transaction[];
  ledger: Ledger;
  valuation: Valuation;
  fx: HistoricalFx | undefined;
  fxState: FxHistoryState;
}

/** Analysis tab: a section picker over Allocation, Correlation, Rebalance and Gains. */
export function AnalysisTab({ portfolio, transactions, ledger, valuation, fx, fxState }: Props) {
  const t = useT();
  const section = usePortfolio((s) => s.analysisSection);
  return (
    <>
      <div className="pf-an-bar">
        <div className="wl-seg pf-sort" role="group" aria-label={t('portfolio.analysis.section')}>
          {ANALYSIS_SECTIONS.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={section === id}
              onClick={() => usePortfolio.getState().set({ analysisSection: id })}
            >
              {t(SECTION_KEY[id])}
            </button>
          ))}
        </div>
      </div>
      <div key={section} className="io-enter">
        {section === 'correlation' ? (
          <Correlation valuation={valuation} />
        ) : section === 'gains' ? (
          <GainsSection
            portfolio={portfolio}
            ledger={ledger}
            valuation={valuation}
            fx={fx}
            fxState={fxState}
          />
        ) : section === 'rebalance' ? (
          <RebalanceSection portfolio={portfolio} valuation={valuation} />
        ) : (
          <AllocationTab portfolio={portfolio} transactions={transactions} valuation={valuation} />
        )}
      </div>
    </>
  );
}
