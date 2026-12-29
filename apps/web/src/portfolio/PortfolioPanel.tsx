import { Briefcase, ChevronDown, Eye, EyeOff, Plus, Settings2, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { errorMessage } from '../api/client';
import { Skeleton } from '../ui/Skeleton';
import { useT } from '../i18n';
import { IconButton } from '../ui/IconButton';
import { Menu, type MenuItem } from '../ui/Menu';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Popover } from '../ui/Popover';
import { useWidth } from '../ui/useWidth';
import { confirmDialog } from '../ui/Prompt';
import { toast } from '../ui/Toast';
import { AnalysisTab } from './AnalysisTab';
import { Activity } from './Activity';
import { Holdings } from './Holdings';
import { BrokerSyncDialog } from './BrokerSyncDialog';
import { ImportDialog } from './ImportDialog';
import { IncomeSection } from './IncomeSection';
import { JournalTab } from './JournalTab';
import { tradePrefill } from './logTrade';
import { PerformanceTab } from './PerformanceTab';
import { PortfolioDialog } from './PortfolioDialog';
import { PortfolioHead, ValueChart, Warnings } from './PortfolioHead';
import { QuickTradeLine } from './QuickTradeLine';
import { Movers, Sectors } from './SidePanels';
import {
  activePortfolio,
  closeComposer,
  loadData,
  loadPortfolios,
  openComposer,
  PORTFOLIO_TABS,
  removePortfolio,
  selectPortfolio,
  usePortfolio,
  type PortfolioTab,
} from './store';
import { useTargetPlan } from './targets';
import { TxFormDialog } from './TxFormDialog';
import { useClassification } from './useClassification';
import { usePerformance } from './usePerformance';
import { useFxHistoryStatus, useLedger, useValuation } from './useValuation';
import '../backtest/backtest.css';
import './portfolio.css';

const TAB_KEY = {
  holdings: 'portfolio.tab.holdings',
  income: 'portfolio.analysis.income',
  activity: 'portfolio.tab.activity',
  performance: 'portfolio.tab.performance',
  analysis: 'portfolio.tab.analysis',
  journal: 'portfolio.tab.journal',
} as const satisfies Record<PortfolioTab, string>;

/** True when a key press belongs to a text field, not to the panel's shortcuts. */
function typing(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

/** Container width above which the section shows its side column and the holdings table. */
const WIDE_FROM = 821;

/** Navigator section: portfolio picker, the value and its curve, and the tabs. */
export function PortfolioPanel() {
  const t = useT();
  const portfolios = usePortfolio((s) => s.portfolios);
  const listStatus = usePortfolio((s) => s.listStatus);
  const listError = usePortfolio((s) => s.listError);
  const dataStatus = usePortfolio((s) => s.dataStatus);
  const dataError = usePortfolio((s) => s.dataError);
  const tab = usePortfolio((s) => s.tab);
  const transactions = usePortfolio((s) => s.transactions);
  const pendingTrade = usePortfolio((s) => s.pendingTrade);
  const composer = usePortfolio((s) => s.composer);
  const importing = usePortfolio((s) => s.importing);
  const privacy = usePortfolio((s) => s.privacy);
  const chartOverlay = usePortfolio((s) => s.chartOverlay);
  const portfolio = usePortfolio(activePortfolio);
  const [dialog, setDialog] = useState<'new' | 'edit' | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [brokerSync, setBrokerSync] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    void loadPortfolios(ac.signal);
    return () => ac.abort();
  }, []);

  // "Log trade for current symbol" opens the add form prefilled, on whatever tab is showing.
  useEffect(() => {
    if (!pendingTrade || !portfolio) return;
    const p = tradePrefill(
      pendingTrade.symbol,
      pendingTrade.symbolCurrency,
      pendingTrade.last,
      portfolio.baseCurrency,
    );
    usePortfolio.getState().set({ pendingTrade: null });
    openComposer('buy', {
      currency: p.currency,
      symbol: p.symbol,
      price: p.price === null ? '' : String(p.price),
    });
  }, [pendingTrade, portfolio]);

  const ledger = useLedger(portfolio, transactions);
  const { lookup: historicalFx, state: fxState } = useFxHistoryStatus(portfolio, transactions);
  const valuation = useValuation(portfolio, ledger, historicalFx);
  const history = usePerformance(portfolio, transactions);
  const rebalanceMode = usePortfolio((s) => s.rebalanceMode);
  const rebalanceFractional = usePortfolio((s) => s.rebalanceFractional);
  const symbols = useMemo(
    () => [...new Set(valuation.rows.map((r) => r.symbol))].sort(),
    [valuation.rows],
  );
  const classify = useClassification(symbols, { sector: true, type: true });
  const plan = useTargetPlan(portfolio, valuation, classify, rebalanceMode, rebalanceFractional);
  const [measure, width] = useWidth();
  const wide = width >= WIDE_FROM;

  const remove = async () => {
    if (!portfolio) return;
    const ok = await confirmDialog({
      title: 'Delete portfolio',
      message: `Delete "${portfolio.name}" with all its transactions and journal entries? This cannot be undone.`,
      okLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await removePortfolio(portfolio.id);
    } catch (e) {
      toast(`Delete failed: ${errorMessage(e)}`, 'error');
    }
  };

  if (listStatus === 'error' && portfolios.length === 0)
    return (
      <div className="rs-error pf-err" role="alert">
        <span>Could not load portfolios: {listError}</span>
        <button type="button" className="io-btn rs-error-btn" onClick={() => void loadPortfolios()}>
          {t('nav.retry')}
        </button>
      </div>
    );

  if (!portfolio && (listStatus === 'loading' || listStatus === 'idle'))
    return (
      <div className="pf-body">
        <Skeleton />
      </div>
    );

  if (!portfolio)
    return (
      <>
        <PanelEmpty
          icon={Briefcase}
          title={t('portfolio.empty.title')}
          text={t('portfolio.empty.text')}
          action={{ label: t('portfolio.create'), icon: Plus, onClick: () => setDialog('new') }}
        />
        {dialog ? <PortfolioDialog portfolio={null} onClose={() => setDialog(null)} /> : null}
      </>
    );

  const menuItems: MenuItem[] = [
    { type: 'header', label: t('portfolio.picker') },
    ...portfolios.map((p): MenuItem => ({
      label: p.name,
      checked: p.id === portfolio.id,
      onSelect: () => void selectPortfolio(p.id),
    })),
    { type: 'separator' },
    {
      label: 'Show trades on chart',
      checked: chartOverlay,
      onSelect: () => usePortfolio.getState().set({ chartOverlay: !chartOverlay }),
    },
    { label: t('portfolio.brokerSync'), onSelect: () => setBrokerSync(true) },
    { type: 'separator' },
    { label: t('portfolio.new'), icon: Plus, onSelect: () => setDialog('new') },
    { label: t('portfolio.settings'), icon: Settings2, onSelect: () => setDialog('edit') },
    { label: t('portfolio.delete'), icon: Trash2, danger: true, onSelect: () => void remove() },
  ];

  const hasRows = transactions.length > 0 && dataStatus !== 'error';
  const quick = dataStatus !== 'error' && (wide || tab === 'holdings' || tab === 'activity');
  // Docked, what moved and the sectors come after the holdings.
  const side = hasRows && valuation.rows.length > 0 && (wide || tab === 'holdings');

  return (
    <div
      className={`pf-panel${wide ? ' pf-wide' : ''}${privacy ? ' private' : ''}`}
      onKeyDown={(e) => {
        if (e.key === 'n' && !e.metaKey && !e.ctrlKey && !e.altKey && !typing(e) && !composer) {
          e.preventDefault();
          openComposer();
        }
      }}
    >
      <div className="pf-top">
        <div className="pf-bar pf-actions">
          <button
            ref={setMenuAnchor}
            type="button"
            className={`pf-pick${menuOpen ? ' open' : ''}`}
            aria-label={`${t('portfolio.picker')}: ${portfolio.name}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
          >
            <span className="pf-pick-name">{portfolio.name}</span>
            <span className="pf-pick-ccy">{portfolio.baseCurrency}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </button>
          <Popover
            anchor={menuAnchor}
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            ignore={[menuAnchor]}
          >
            <Menu items={menuItems} onClose={() => setMenuOpen(false)} />
          </Popover>
          <IconButton
            icon={privacy ? EyeOff : Eye}
            label={privacy ? 'Show amounts' : 'Hide amounts'}
            active={privacy}
            onClick={() => usePortfolio.getState().set({ privacy: !privacy })}
          />
          <button
            type="button"
            className="io-btn io-btn-primary pf-btn"
            title="Add transaction (N)"
            onClick={() => openComposer()}
          >
            <Plus size={14} aria-hidden="true" /> Add
          </button>
        </div>
        <div className="pf-tabs" role="tablist" aria-label={t('portfolio.view')}>
          {PORTFOLIO_TABS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              // A tab chosen from elsewhere may sit past the edge.
              ref={
                tab === id
                  ? (el) => el?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
                  : undefined
              }
              onClick={() => usePortfolio.getState().set({ tab: id })}
            >
              {t(TAB_KEY[id])}
            </button>
          ))}
        </div>
      </div>
      {dataStatus === 'error' ? (
        <div className="rs-error pf-err" role="alert">
          <span>Could not load this portfolio: {dataError}</span>
          <button
            type="button"
            className="io-btn rs-error-btn"
            onClick={() => void loadData(portfolio.id)}
          >
            {t('nav.retry')}
          </button>
        </div>
      ) : null}
      <div className="pf-body sx" ref={measure}>
        <div className="pf-cols">
          <div className="pf-col-quick">
            {quick ? <QuickTradeLine portfolio={portfolio} ledger={ledger} /> : null}
          </div>
          <div className="pf-col-main">
            {hasRows ? (
              <>
                <Warnings portfolio={portfolio} ledger={ledger} valuation={valuation} />
                {tab === 'holdings' ? (
                  <>
                    <PortfolioHead portfolio={portfolio} valuation={valuation} />
                    <ValueChart portfolio={portfolio} history={history} wide={wide} />
                  </>
                ) : null}
              </>
            ) : null}
            {dataStatus === 'loading' && transactions.length === 0 ? (
              <Skeleton />
            ) : tab === 'holdings' ? (
              <Holdings
                portfolio={portfolio}
                transactions={transactions}
                ledger={ledger}
                valuation={valuation}
                classify={classify}
                plan={plan}
                wide={wide}
              />
            ) : tab === 'income' ? (
              <IncomeSection
                portfolio={portfolio}
                ledger={ledger}
                valuation={valuation}
                fx={historicalFx}
              />
            ) : tab === 'activity' ? (
              <Activity portfolio={portfolio} transactions={transactions} />
            ) : tab === 'performance' ? (
              <PerformanceTab
                portfolio={portfolio}
                transactions={transactions}
                history={history}
                wide={wide}
              />
            ) : tab === 'analysis' ? (
              <AnalysisTab
                portfolio={portfolio}
                transactions={transactions}
                ledger={ledger}
                valuation={valuation}
                fx={historicalFx}
                fxState={fxState}
              />
            ) : (
              <JournalTab portfolio={portfolio} transactions={transactions} ledger={ledger} />
            )}
          </div>
          <div className="pf-col-side">
            {side ? (
              <>
                <Movers rows={valuation.rows} base={portfolio.baseCurrency} />
                <Sectors
                  portfolio={portfolio}
                  valuation={valuation}
                  classify={classify}
                  plan={plan}
                />
              </>
            ) : null}
          </div>
        </div>
      </div>
      {dialog ? (
        <PortfolioDialog
          portfolio={dialog === 'edit' ? portfolio : null}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {composer ? (
        <TxFormDialog
          key={`${composer.editing?.id ?? 'new'}|${composer.form.kind}|${composer.form.symbol}|${composer.form.time}`}
          portfolio={portfolio}
          editing={composer.editing}
          initial={composer.form}
          ledger={ledger}
          {...(composer.onCreated ? { onCreated: composer.onCreated } : {})}
          onClose={closeComposer}
        />
      ) : null}
      {brokerSync ? (
        <BrokerSyncDialog portfolio={portfolio} onClose={() => setBrokerSync(false)} />
      ) : null}
      {importing ? (
        <ImportDialog
          portfolio={portfolio}
          onClose={() => usePortfolio.getState().set({ importing: false })}
        />
      ) : null}
    </div>
  );
}
