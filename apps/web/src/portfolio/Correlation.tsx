import type { Valuation } from '@tickerglass/portfolio';
import { MIN_RETURNS, closesSince, correlationMatrix, monthsBefore } from '@tickerglass/portfolio';
import { ChevronRight } from 'lucide-react';
import { useMemo } from 'react';
import { useT } from '../i18n';
import { Reveal } from '../ui/Reveal';
import { Skeleton } from '../ui/Skeleton';
import { CORR_LOOKBACKS, usePortfolio, type CorrLookback } from './store';
import { useCorrelationCloses } from './useCorrelationCloses';

/** Most holdings in the matrix: it has to fit a narrow panel. */
export const CORR_MAX = 10;

const MONTHS: Record<CorrLookback, number> = { '3M': 3, '6M': 6, '1Y': 12 };

/** Open holdings by base-currency market value, largest first (one entry per symbol). */
export function topHoldings(valuation: Pick<Valuation, 'rows'>): {
  symbols: string[];
  total: number;
} {
  const w = new Map<string, number>();
  for (const r of valuation.rows) {
    if (r.quantity <= 0 || r.marketValueBase === null || !(r.marketValueBase > 0)) continue;
    w.set(r.symbol, (w.get(r.symbol) ?? 0) + r.marketValueBase);
  }
  const sorted = [...w.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { symbols: sorted.slice(0, CORR_MAX).map(([s]) => s), total: sorted.length };
}

/** Short axis label: "BTC-USD" -> "BTC", "SAP.DE" -> "SAP". */
export const shortSymbol = (s: string): string => s.split(/[.-]/)[0]!.slice(0, 4);

type Rgb = readonly [number, number, number];
const GREY: Rgb = [66, 72, 84];
const BLUE: Rgb = [58, 92, 196];
const AMBER: Rgb = [156, 96, 30];

/**
 * Cell colour for a correlation in [-1, 1]: grey at 0, blue towards +1, amber towards -1. No
 * green/red, since neither a high nor a low correlation is good or bad by itself. White text
 * keeps 4.5:1 at both ends.
 */
export function corrColor(v: number): string {
  const p = Math.max(-1, Math.min(1, v));
  const to = p < 0 ? AMBER : BLUE;
  const m = Math.abs(p);
  const c = GREY.map((g, i) => Math.round(g + (to[i]! - g) * m));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

/** ".62" / "-.62": two decimals without the leading zero, so a cell stays narrow. */
const cellText = (v: number): string => v.toFixed(2).replace(/^(-?)0\./, '$1.');

export function Correlation({ valuation }: { valuation: Pick<Valuation, 'rows'> }) {
  const t = useT();
  const open = usePortfolio((s) => s.corrOpen);
  const lookback = usePortfolio((s) => s.corrLookback);
  const top = useMemo(() => topHoldings(valuation), [valuation]);
  // Quote ticks rebuild the valuation; only a changed list (or order) should recompute below.
  const listKey = top.symbols.join('|');
  const symbols = useMemo(() => (listKey ? listKey.split('|') : []), [listKey]);
  const total = top.total;
  const { loading, closes, failed } = useCorrelationCloses(symbols, open);

  const result = useMemo(() => {
    // While a changed set loads, the previous result stays up for the symbols both share.
    const have = symbols.filter((s) => closes[s]);
    if (have.length < 2) return null;
    const cut: Record<string, ReturnType<typeof closesSince>> = {};
    for (const s of have) {
      const series = closes[s];
      if (!series?.length) continue;
      cut[s] = closesSince(series, monthsBefore(series[series.length - 1]!.t, MONTHS[lookback]));
    }
    return correlationMatrix(have, cut);
  }, [symbols, closes, lookback]);

  return (
    <>
      <button
        type="button"
        className="pf-section pf-disclosure"
        aria-expanded={open}
        onClick={() => usePortfolio.getState().set({ corrOpen: !open })}
      >
        <ChevronRight size={13} aria-hidden="true" />
        {t('portfolio.corr.title')}
      </button>
      <Reveal open={open}>
        <div className="pf-corr">
          {symbols.length < 2 ? (
            <p className="pf-muted pf-note">{t('portfolio.corr.needTwo')}</p>
          ) : (
            <>
              <div className="pf-corr-bar">
                <div
                  className="wl-seg pf-sort"
                  role="group"
                  aria-label={t('portfolio.corr.lookback')}
                >
                  {CORR_LOOKBACKS.map((l) => (
                    <button
                      key={l}
                      type="button"
                      aria-pressed={lookback === l}
                      onClick={() => usePortfolio.getState().set({ corrLookback: l })}
                    >
                      {l}
                    </button>
                  ))}
                </div>
                {result?.average != null ? (
                  <span className="pf-corr-avg" title={t('portfolio.corr.average')}>
                    {t('portfolio.corr.average')}{' '}
                    <b className="rs-num">{result.average.toFixed(2)}</b>
                  </span>
                ) : null}
              </div>
              {loading && !result ? <Skeleton /> : null}
              {result ? (
                <table className="pf-corr-table" aria-label={t('portfolio.corr.matrix')}>
                  <thead>
                    <tr>
                      <td />
                      {result.symbols.map((s) => (
                        <th key={s} scope="col" title={s}>
                          {shortSymbol(s)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.symbols.map((row, i) => (
                      <tr key={row}>
                        <th scope="row" title={row}>
                          {shortSymbol(row)}
                        </th>
                        {result.matrix[i]!.map((v, j) => {
                          const col = result.symbols[j]!;
                          if (i === j)
                            return (
                              <td key={col} className="rs-num pf-corr-self" title={row}>
                                —
                              </td>
                            );
                          const value = v === null ? t('portfolio.corr.noData') : v.toFixed(2);
                          return (
                            <td
                              key={col}
                              className="rs-num"
                              style={v === null ? undefined : { background: corrColor(v) }}
                              title={t('portfolio.corr.cell', { a: row, b: col, v: value })}
                            >
                              {v === null ? '–' : cellText(v)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
              {total > symbols.length ? (
                <p className="pf-muted pf-note">
                  {t('portfolio.corr.topN', { n: String(symbols.length), total: String(total) })}
                </p>
              ) : null}
              {failed.length ? (
                <div className="pf-warn" role="status">
                  {t('portfolio.corr.failed', { symbols: failed.join(', ') })}
                </div>
              ) : null}
              <p className="pf-muted pf-note">
                {t('portfolio.corr.hint', { min: String(MIN_RETURNS) })}
              </p>
            </>
          )}
        </div>
      </Reveal>
    </>
  );
}
