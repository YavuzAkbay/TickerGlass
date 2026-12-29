import { Pause, Play } from 'lucide-react';
import { useT } from '../../i18n';
import { useLiveQuotes } from '../../quotes/hooks';
import { changeClass, fmtSigned } from '../../sidebar/format';
import { summarize } from '../../quotes/summary';
import type { ScreenerClass } from '../universe/types';

interface Props {
  cls: ScreenerClass;
  /** Symbols in the scanned slice (the breadth population). */
  scanSymbols: string[];
  /** "Top 100 of 500" info line; empty when there is nothing to add. */
  universeInfo: string;
  /** The sort order is re-applied as quotes change (false while held or paused). */
  sortLive: boolean;
  /** The user paused the live order (the toggle's state). */
  manualPause: boolean;
  /** Why the order is held right now, for the tooltip (null when live or paused by hand). */
  holdReason: 'pointer' | 'focus' | 'menu' | null;
  onTogglePause: () => void;
  /** True until the first quotes arrived. */
  loading: boolean;
}

/** The results' summary, in the footer: breadth of the scanned slice and the live order toggle. */
export function ScanStrip({
  cls,
  scanSymbols,
  universeInfo,
  sortLive,
  manualPause,
  holdReason,
  onTogglePause,
  loading,
}: Props) {
  const t = useT();
  const quotes = useLiveQuotes(scanSymbols);
  const s = summarize(scanSymbols, quotes);
  const title = manualPause
    ? t('scr.pausedSortTitle')
    : sortLive
      ? t('scr.liveSortTitle')
      : holdReason === 'menu'
        ? t('scr.heldMenuTitle')
        : holdReason === 'focus'
          ? t('scr.heldFocusTitle')
          : t('scr.heldPointerTitle');

  return (
    <div className="scr-strip" data-testid="scr-strip">
      <button
        type="button"
        className="scr-textbtn scr-live-toggle"
        aria-label={t(manualPause ? 'scx.resumeSort' : 'scx.pauseSort')}
        aria-pressed={manualPause}
        data-testid="scr-live-toggle"
        title={title}
        onClick={onTogglePause}
      >
        {manualPause ? (
          <Play size={14} aria-hidden="true" />
        ) : (
          <Pause size={14} aria-hidden="true" />
        )}
      </button>
      {s.count ? (
        <span className="scr-breadth" data-testid="scr-overview">
          <span className="rs-num up">{t('scr.ovUp').replace('{n}', String(s.up))}</span>
          <span className="rs-num down">{t('scr.ovDown').replace('{n}', String(s.down))}</span>
          {s.flat ? (
            <span className="rs-num muted">{t('scr.ovFlat').replace('{n}', String(s.flat))}</span>
          ) : null}
          {s.avgChange !== null ? (
            <span className="scr-ov-avg">
              {t('scr.ovAvg')}{' '}
              <span className={`rs-num ${changeClass(s.avgChange, 2)}`}>
                {fmtSigned(s.avgChange, 2, '%')}
              </span>
            </span>
          ) : null}
          {s.top && s.top.changePercent > 0 ? (
            <span className="scr-ov-mover">
              {t('scr.ovTop')} <b className="rs-num">{shortSym(s.top.symbol, cls)}</b>{' '}
              <span className={`rs-num ${changeClass(s.top.changePercent, 2)}`}>
                {fmtSigned(s.top.changePercent, 2, '%')}
              </span>
            </span>
          ) : null}
          {s.bottom && s.bottom.changePercent < 0 ? (
            <span className="scr-ov-mover">
              {t('scr.ovBottom')} <b className="rs-num">{shortSym(s.bottom.symbol, cls)}</b>{' '}
              <span className={`rs-num ${changeClass(s.bottom.changePercent, 2)}`}>
                {fmtSigned(s.bottom.changePercent, 2, '%')}
              </span>
            </span>
          ) : null}
        </span>
      ) : (
        <span className="scr-strip-hint">{loading ? t('scr.loading') : t('scr.waiting')}</span>
      )}
      {universeInfo ? (
        <span className="scr-universe-info rs-num" data-testid="scr-universe-info">
          {universeInfo}
        </span>
      ) : null}
    </div>
  );
}

const shortSym = (symbol: string, cls: ScreenerClass): string =>
  cls === 'commodities' ? symbol.replace('=F', '') : symbol;
