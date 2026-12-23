import { useEffect, useMemo, useState } from 'react';
import { getJson } from '../api/client';
import type { Quote } from '../api/types';
import { BriefCard, type BriefLabels } from '../ai/BriefCard';
import { useT } from '../i18n';
import { useQuoteStore } from '../quotes/store';
import type { LiveQuote } from '../quotes/types';
import { requestSnapshot, type SnapshotRow } from '../screener/server/snapshot';
import { Modal } from '../ui/Modal';
import { Reveal } from '../ui/Reveal';
import { Skeleton } from '../ui/Skeleton';
import {
  reviewBrief,
  reviewRows,
  uniqueSymbols,
  type ReviewMeta,
  type ReviewQuote,
} from '../watchlist/reviewBrief';
import './dialogs.css';
import './watchlistReview.css';

/** What the menus pass: the list title and its symbols in display order. */
export interface WatchlistReviewArg {
  title: string;
  symbols: string[];
  /** Section and flag of each symbol. */
  meta?: Record<string, ReviewMeta>;
}

/** Symbols per one-shot `/quotes` request. */
const QUOTE_CHUNK = 50;
/** Quote requests in flight at once. */
const QUOTE_PARALLEL = 3;

/** Stable key of a symbol set (order does not matter). */
export function symbolsHash(symbols: readonly string[]): string {
  const s = [...symbols].sort().join(',');
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return `${symbols.length}:${h.toString(36)}`;
}

export interface Loaded {
  quotes: Record<string, ReviewQuote>;
  snapshot: Record<string, SnapshotRow | null>;
  at: Date;
}

const fromLive = (q: LiveQuote | undefined): ReviewQuote | undefined =>
  q && q.last !== null ? { last: q.last, changePercent: q.changePercent } : undefined;

/**
 * Quotes from the live store; symbols it lacks come from one-shot `/quotes` fetches (failures
 * skipped), three chunks at a time. Stops starting requests once `alive()` is false.
 */
async function loadQuotes(
  symbols: string[],
  alive: () => boolean,
): Promise<Record<string, ReviewQuote>> {
  const live = useQuoteStore.getState().quotes;
  const out: Record<string, ReviewQuote> = {};
  const chunks: string[][] = [];
  let missing: string[] = [];
  for (const s of symbols) {
    const q = fromLive(live[s]);
    if (q) out[s] = q;
    else missing.push(s);
  }
  for (; missing.length; missing = missing.slice(QUOTE_CHUNK))
    chunks.push(missing.slice(0, QUOTE_CHUNK));
  let next = 0;
  const worker = async () => {
    while (alive() && next < chunks.length) {
      const chunk = chunks[next++]!;
      try {
        const list = await getJson<Quote[]>(
          `/quotes?symbols=${encodeURIComponent(chunk.join(','))}`,
        );
        for (const q of list)
          out[q.symbol.toUpperCase()] = { last: q.last, changePercent: q.changePercent };
      } catch {
        // Rows without a quote show n/a in the table.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(QUOTE_PARALLEL, chunks.length) }, worker));
  return out;
}

export default function WatchlistReviewDialog({
  onClose,
  arg,
}: {
  onClose: () => void;
  arg?: unknown;
}) {
  const t = useT();
  const {
    title,
    symbols: raw,
    meta,
  } = (arg as WatchlistReviewArg | undefined) ?? {
    title: '',
    symbols: [],
  };
  const symbols = useMemo(() => uniqueSymbols(raw), [raw]);
  const key = symbols.join(',');
  const [loaded, setLoaded] = useState<{ key: string; data: Loaded } | null>(null);

  useEffect(() => {
    if (!symbols.length) return;
    let alive = true;
    const done = (quotes: Record<string, ReviewQuote>, rows: (SnapshotRow | null)[]) => {
      if (!alive) return;
      const snapshot: Record<string, SnapshotRow | null> = {};
      symbols.forEach((s, i) => {
        snapshot[s] = rows[i] ?? null;
      });
      setLoaded({ key, data: { quotes, snapshot, at: new Date() } });
    };
    Promise.all([
      loadQuotes(symbols, () => alive),
      Promise.all(symbols.map((s) => requestSnapshot(s))),
    ]).then(
      ([quotes, rows]) => done(quotes, rows),
      () => done({}, []),
    );
    return () => {
      alive = false;
    };
    // `key` stands for `symbols`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const data = loaded && loaded.key === key ? loaded.data : null;

  return (
    <Modal
      title={t('wl.review.title', { title })}
      className="dlg-wlreview"
      onClose={onClose}
      width={560}
      footer={
        <>
          <div className="dlg-footer-spacer" />
          <button type="button" className="io-btn" onClick={onClose}>
            {t('wl.review.close')}
          </button>
        </>
      }
    >
      <ReviewView title={title} symbols={symbols} data={data} meta={meta} />
    </Modal>
  );
}

/** The dialog content: count, as-of time, the data toggle and the AI card (exported for tests). */
export function ReviewView({
  title,
  symbols,
  data,
  meta,
  initialShowData = false,
}: {
  title: string;
  symbols: string[];
  /** Null while the numbers load. */
  data: Loaded | null;
  meta?: Record<string, ReviewMeta> | undefined;
  initialShowData?: boolean;
}) {
  const t = useT();
  const [showData, setShowData] = useState(initialShowData);
  const key = symbols.join(',');
  const brief = useMemo(() => {
    if (!data) return '';
    const rows = reviewRows(symbols, data.quotes, data.snapshot, meta);
    return reviewBrief(rows, { title, asOf: data.at.toLocaleString() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, title, key, meta]);
  const labels: BriefLabels = {
    title: t('wl.review.aiTitle'),
    ask: t('wl.review.aiAsk'),
    off: t('wl.review.aiOff'),
    empty: t('wl.review.aiEmpty'),
    cloud: t('wl.review.aiCloud', { connection: '{connection}' }),
    cloudUnnamed: t('wl.review.aiCloudUnnamed'),
    stale: t('wl.review.aiStale'),
    error: t('wl.review.aiError', { error: '{error}' }),
  };
  return (
    <div className="dlg-settings-content" data-testid="wl-review">
      {!symbols.length ? (
        <p className="dlg-wlreview-note" data-testid="wl-review-empty">
          {t('wl.review.empty')}
        </p>
      ) : (
        <>
          <div className="dlg-wlreview-meta">
            <span className="dlg-wlreview-count" data-testid="wl-review-count">
              {t('wl.review.count', { count: symbols.length })}
            </span>
            <span data-testid="wl-review-asof">
              {data
                ? t('wl.review.asOf', { time: data.at.toLocaleString() })
                : t('wl.review.loading')}
            </span>
            {data ? (
              <button
                type="button"
                className="io-btn dlg-wlreview-toggle"
                aria-pressed={showData}
                data-testid="wl-review-toggle"
                onClick={() => setShowData((v) => !v)}
              >
                {showData ? t('wl.review.hideData') : t('wl.review.showData')}
              </button>
            ) : null}
          </div>
          <Reveal open={!!data && showData}>
            <pre className="dlg-wlreview-data" data-testid="wl-review-data">
              {brief}
            </pre>
          </Reveal>
          {data ? (
            <div className="io-enter">
              <BriefCard
                brief={brief}
                resetKey={`${title}|${symbolsHash(symbols)}`}
                purpose="watchlist"
                question={t('wl.review.aiQuestion')}
                labels={labels}
                testIdPrefix="wl-review-ai"
              />
            </div>
          ) : (
            <Skeleton />
          )}
        </>
      )}
    </div>
  );
}
