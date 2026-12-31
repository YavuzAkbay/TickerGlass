/** One button listing every exchange with its state and its share of the sizes shown. */
import { ChevronDown, Circle, CircleCheck, CircleDashed, CircleSlash } from 'lucide-react';
import { useState } from 'react';
import { useT, type MessageKey } from '../i18n';
import { Popover } from '../ui/Popover';
import type { BookFrame, VenueState, VenueStatus } from './api';
import '../ui/section.css';

export const STATE_KEYS: Record<VenueState, MessageKey> = {
  live: 'of.state.live',
  connecting: 'of.state.connecting',
  stale: 'of.state.stale',
  unavailable: 'of.state.unavailable',
  off: 'of.state.off',
};
export const STATE_ICONS = {
  live: CircleCheck,
  connecting: CircleDashed,
  stale: CircleSlash,
  unavailable: CircleSlash,
  off: Circle,
} as const;

export function VenueList({
  venues,
  share,
}: {
  venues: readonly VenueStatus[];
  share: BookFrame['share'] | undefined;
}) {
  const t = useT();
  return (
    <ul className="of-venues">
      {venues.map((v) => {
        const Icon = STATE_ICONS[v.state];
        const part = v.state === 'live' ? share?.[v.id] : undefined;
        return (
          <li key={v.id} data-state={v.state} data-testid={`of-venue-${v.id}`}>
            <Icon size={14} aria-hidden="true" />
            <span className="of-venue-name">
              {v.name}
              <em>
                {[t(STATE_KEYS[v.state]), v.pair, v.converted ? t('of.venue.converted') : null]
                  .filter(Boolean)
                  .join(' · ')}
              </em>
              {v.reason ? <em>{v.reason}</em> : null}
            </span>
            <b>{part === undefined ? '' : `${Math.round(part * 100)}%`}</b>
          </li>
        );
      })}
    </ul>
  );
}

export function VenueMenu({
  venues,
  share,
  onChoose,
  chooseLabel,
}: {
  venues: readonly VenueStatus[];
  share: BookFrame['share'] | undefined;
  /** Opens the exchange switches in Settings; admins only. */
  onChoose?: (() => void) | undefined;
  /** For a single source instead of the exchanges. */
  chooseLabel?: string | undefined;
}) {
  const t = useT();
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const on = venues.filter((v) => v.state !== 'off');
  const live = on.filter((v) => v.state === 'live').length;
  const label =
    venues.length === 1
      ? venues[0]!.name
      : live === on.length
        ? t('of.venues.all', { total: on.length })
        : t('of.venues.count', { live, total: on.length });
  return (
    <>
      <button
        ref={setBtn}
        type="button"
        className="fm-btn of-venue-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t('of.venues')}: ${label}`}
        data-testid="of-venues"
        onClick={() => setOpen((o) => !o)}
      >
        <span>{label}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <Popover
        anchor={btn}
        open={open}
        onClose={() => setOpen(false)}
        placement="bottom-end"
        ignore={[btn]}
        sheet
      >
        <div className="of-venue-pop" role="group" aria-label={t('of.venues')}>
          <VenueList venues={venues} share={share} />
          {onChoose ? (
            <button
              type="button"
              className="io-btn"
              data-testid="of-choose"
              onClick={() => {
                setOpen(false);
                onChoose();
              }}
            >
              {chooseLabel ?? t('of.venues.choose')}
            </button>
          ) : null}
        </div>
      </Popover>
    </>
  );
}
