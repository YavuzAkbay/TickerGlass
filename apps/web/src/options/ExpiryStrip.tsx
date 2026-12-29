/** One button per expiry, with days left and (for chains loaded so far) the expected move. */
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useT } from '../i18n';
import { knownMovePct, readMovesVersion, subscribeMoves } from './api';
import { daysUntil, fmtExpiry, fmtPct } from './chain';

export function ExpiryStrip({
  symbol,
  expiries,
  selected,
  now,
  current,
  onPick,
}: {
  symbol: string;
  expiries: readonly string[];
  selected: string | null;
  now: number;
  /** Expected move of the chain on screen (it may come from the warm cache). */
  current: { expiry: string | null; pct: number | null } | null;
  onPick: (expiry: string) => void;
}) {
  const t = useT();
  useSyncExternalStore(subscribeMoves, readMovesVersion, readMovesVersion);
  const strip = useRef<HTMLDivElement>(null);
  // Not scrollIntoView: that would also scroll the panel.
  useLayoutEffect(() => {
    const box = strip.current;
    const on = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!box || !on) return;
    const left = on.offsetLeft - box.offsetLeft;
    if (left < box.scrollLeft || left + on.offsetWidth > box.scrollLeft + box.clientWidth)
      box.scrollLeft = left - (box.clientWidth - on.offsetWidth) / 2;
  }, [selected, expiries]);
  const year = new Date(now).getUTCFullYear();
  return (
    <div
      className="opt-exps"
      role="group"
      aria-label={t('opx.expiries')}
      data-testid="opt-expiry"
      ref={strip}
    >
      {expiries.map((d) => {
        const days = daysUntil(d, now);
        const pct =
          current && current.expiry === d && current.pct !== null
            ? current.pct
            : knownMovePct(symbol, d);
        return (
          <button
            key={d}
            type="button"
            aria-pressed={d === selected}
            data-testid={`opt-expiry-${d}`}
            onClick={() => onPick(d)}
          >
            {fmtExpiry(d, !d.startsWith(String(year)))}
            <span className="sx-num">
              {days === null ? null : <span>{t('opx.days', { days: String(days) })}</span>}
              {pct === undefined ? null : <span>{t('opx.move', { pct: fmtPct(pct) })}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
