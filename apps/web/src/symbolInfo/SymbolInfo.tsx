import type { LiveQuote } from '../quotes/types';
import { useDebouncedValue } from './hooks';
import { EarningsRecap } from './EarningsRecap';
import { FilingsSection } from './FilingsSection';
import { HoldersSection } from './HoldersSection';
import { InsiderTrades } from './InsiderTrades';
import { KeyStats } from './KeyStats';
import { PerformanceStrip } from './PerformanceStrip';
import { SymbolAlerts } from './SymbolAlerts';
import { SymbolNews } from './SymbolNews';
import { UpcomingEvents } from './UpcomingEvents';
import './symbolInfo.css';

interface Props {
  symbol: string;
  quote: LiveQuote | undefined;
  /** The pane shows the market cap itself (screener universe). */
  showMarketCap?: boolean;
  /** List this symbol's alerts and notes. */
  withAlerts?: boolean;
  /** False when the pane draws the 52-week range above these sections. */
  showRange?: boolean;
}

/**
 * The detail sections shared by the Watchlists and Screener panes. The symbol is debounced
 * before anything is fetched, so moving through rows with the keyboard asks for nothing until
 * the selection rests; the sections show placeholders meanwhile, never the previous symbol.
 */
export function SymbolInfo({
  symbol,
  quote,
  showMarketCap = true,
  withAlerts = false,
  showRange = true,
}: Props) {
  const settled = useDebouncedValue(symbol);
  const shown = settled === symbol ? symbol : null;
  return (
    <div className="si-root" data-testid="si-root" data-symbol={shown ?? ''}>
      <PerformanceStrip symbol={shown} />
      <KeyStats symbol={shown} quote={quote} showMarketCap={showMarketCap} showRange={showRange} />
      <InsiderTrades symbol={shown} />
      <FilingsSection symbol={shown} />
      <EarningsRecap symbol={shown} />
      <HoldersSection symbol={shown} />
      <UpcomingEvents symbol={shown} />
      <SymbolNews symbol={shown} />
      {withAlerts ? <SymbolAlerts symbol={symbol} /> : null}
    </div>
  );
}
