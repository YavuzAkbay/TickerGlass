import { useLiveQuote } from '../quotes/hooks';
import { changeClass, fmtAuto, fmtSigned } from '../sidebar/format';
import { useChartView } from '../store/chartView';

/** The chart symbol with its live price, in the header of the per-symbol sections. */
export function HeadSymbol() {
  const symbol = useChartView((s) => s.symbol);
  const quote = useLiveQuote(symbol || null);
  if (!symbol) return null;
  return (
    <span className="nav-head-sym" data-testid="nav-head-symbol">
      <b>{symbol}</b>
      {quote?.last != null ? (
        <span className="rs-num nav-head-price">{fmtAuto(quote.last)}</span>
      ) : null}
      {quote?.changePercent != null ? (
        <span className={`rs-num ${changeClass(quote.changePercent, 2)}`}>
          {fmtSigned(quote.changePercent, 2, '%')}
        </span>
      ) : null}
    </span>
  );
}
