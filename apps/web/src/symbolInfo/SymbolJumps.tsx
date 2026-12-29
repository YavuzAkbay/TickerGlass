import { Bell, ChartLine, Landmark, Sigma } from 'lucide-react';
import { commands } from '../commands/registry';
import { useT } from '../i18n';
import { useUiStore, type NavSection } from '../store/ui';
import './symbolInfo.css';

interface Props {
  symbol: string;
  /** Replaces what "Chart" does (the default sets the chart symbol and closes the screen). */
  onChart?: (symbol: string) => void;
}

/** Where to go next with a symbol: the four jumps of the detail panes. */
export function SymbolJumps({ symbol, onChart }: Props) {
  const t = useT();
  const leave = () => {
    commands.execute('chart.setSymbol', symbol);
    useUiStore.getState().closeScreen();
  };
  const section = (nav: NavSection) => {
    leave();
    useUiStore.getState().showNav(nav);
  };
  return (
    <div className="si-jumps" role="group" aria-label={t('wlx.jumps')}>
      <button
        type="button"
        className="io-btn io-btn-primary"
        aria-label={t('wlp.openChart')}
        data-testid="si-jump-chart"
        onClick={() => (onChart ? onChart(symbol) : leave())}
      >
        <ChartLine size={14} aria-hidden="true" />
        {t('wlx.jumpChart')}
      </button>
      <button
        type="button"
        className="io-btn"
        data-testid="si-jump-fundamentals"
        onClick={() => section('fundamentals')}
      >
        <Landmark size={14} aria-hidden="true" />
        {t('wlx.jumpFundamentals')}
      </button>
      <button
        type="button"
        className="io-btn"
        data-testid="si-jump-options"
        onClick={() => section('options')}
      >
        <Sigma size={14} aria-hidden="true" />
        {t('wlx.jumpOptions')}
      </button>
      <button
        type="button"
        className="io-btn"
        data-testid="si-jump-alert"
        onClick={() => commands.execute('alert.create', { symbol })}
      >
        <Bell size={14} aria-hidden="true" />
        {t('wlx.jumpAlert')}
      </button>
    </div>
  );
}
