import { useT } from '../i18n';
import { useLiveQuotes } from '../quotes/hooks';
import { Sparkline } from '../sidebar/watchlist/Sparkline';
import { changeClass, fmtAuto, fmtSigned } from '../sidebar/format';
import { openInChart } from '../screener/page/actions';
import { INDEXES } from './model';

const SYMBOLS = INDEXES.map((i) => i.symbol);

/** Index strip: last, day change and a 30-session sparkline per index; live quotes. */
export function IndexTiles() {
  const t = useT();
  const quotes = useLiveQuotes(SYMBOLS);
  return (
    <section className="ov-index-grid" aria-label={t('ov.indexes')} data-testid="ov-indexes">
      {INDEXES.map((idx) => {
        const q = quotes[idx.symbol];
        const last = q?.last ?? null;
        const chg = q?.changePercent ?? null;
        return (
          <button
            key={idx.symbol}
            type="button"
            className="ov-index"
            data-testid={`ov-index-${idx.symbol}`}
            onClick={() => openInChart(idx.symbol)}
          >
            <span className="ov-index-text">
              <span className="ov-index-name">{t(idx.name)}</span>
              <span className="ov-index-nums">
                <span className="sx-num" data-testid={`ov-index-last-${idx.symbol}`}>
                  {fmtAuto(last)}
                </span>
                <span
                  className={`sx-num ${changeClass(chg, 2)}`}
                  data-testid={`ov-index-chg-${idx.symbol}`}
                >
                  {fmtSigned(chg, 2, '%')}
                </span>
              </span>
            </span>
            <span className="ov-index-spark">
              <Sparkline symbol={idx.symbol} width={72} height={30} last={last} />
            </span>
          </button>
        );
      })}
    </section>
  );
}
