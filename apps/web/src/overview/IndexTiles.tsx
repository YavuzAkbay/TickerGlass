import { useT } from '../i18n';
import { useLiveQuotes } from '../quotes/hooks';
import { Sparkline } from '../sidebar/watchlist/Sparkline';
import { changeClass, fmtAuto, fmtSigned } from '../sidebar/format';
import { openInChart } from '../screener/page/actions';
import { INDEXES } from './model';

const SYMBOLS = INDEXES.map((i) => i.symbol);

/** Index snapshot: last, day change and a 30-session sparkline per index; live quotes. */
export function IndexTiles() {
  const t = useT();
  const quotes = useLiveQuotes(SYMBOLS);
  return (
    <section className="ov-card" aria-labelledby="ov-h-indexes" data-testid="ov-indexes">
      <h2 className="ov-label" id="ov-h-indexes">
        {t('ov.indexes')}
      </h2>
      <div className="ov-index-grid">
        {INDEXES.map((idx) => {
          const q = quotes[idx.symbol];
          const last = q?.last ?? null;
          const chg = q?.changePercent ?? null;
          return (
            <button
              key={idx.symbol}
              type="button"
              className="ov-tile"
              data-testid={`ov-index-${idx.symbol}`}
              onClick={() => openInChart(idx.symbol)}
            >
              <span className="ov-tile-name">{t(idx.name)}</span>
              <span className="ov-tile-num ov-num" data-testid={`ov-index-last-${idx.symbol}`}>
                {fmtAuto(last)}
              </span>
              <span
                className={`ov-tile-sub ov-num ${changeClass(chg, 2)}`}
                data-testid={`ov-index-chg-${idx.symbol}`}
              >
                {fmtSigned(chg, 2, '%')}
              </span>
              <span className="ov-tile-spark">
                <Sparkline symbol={idx.symbol} width={160} height={26} last={last} fluid />
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
