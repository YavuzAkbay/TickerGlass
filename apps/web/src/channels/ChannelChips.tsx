import type { DeliveryChannel } from '@tickerglass/alerts';
import { Plus } from 'lucide-react';
import type { AlertChannels } from '../api/alerts';
import { useT } from '../i18n';
import { CHANNEL_ICONS } from './icons';
import { CHANNEL_NAMES, isConnected, offered } from './model';
import './channels.css';

/**
 * Picks the channels something is sent to, among the ones connected in Settings → Channels.
 * A chosen channel that is not connected stays listed (dashed) so it can be switched off.
 */
export function ChannelChips({
  channels,
  selected,
  onToggle,
  onManage,
  always,
  label,
  testId,
}: {
  /** null while loading. */
  channels: AlertChannels | null;
  selected: (id: DeliveryChannel) => boolean;
  onToggle: (id: DeliveryChannel, on: boolean) => void;
  /** Opens the channel settings; left out for users who cannot change them. */
  onManage?: (() => void) | undefined;
  /** Offered even when not connected (a webhook with its own address). */
  always?: readonly DeliveryChannel[];
  label: string;
  /** Prefix of the checkboxes' test ids. */
  testId?: string;
}) {
  const t = useT();
  const ids = offered(channels, selected, always);
  if (channels && !ids.length)
    return (
      <div className="chn-none">
        <span>{t(onManage ? 'chan.none' : 'chan.none.user')}</span>
        {onManage ? (
          <button type="button" className="io-btn" onClick={onManage}>
            {t('chan.setUpFirst')}
          </button>
        ) : null}
      </div>
    );
  return (
    <div className="chn-chips" role="group" aria-label={label}>
      {ids.map((id) => {
        const Icon = CHANNEL_ICONS[id];
        const missing = !!channels && !isConnected(channels, id) && !always?.includes(id);
        return (
          <label
            key={id}
            className={`chn-chip${missing ? ' chn-chip-missing' : ''}`}
            title={missing ? t('chan.notConnected') : undefined}
          >
            <input
              type="checkbox"
              checked={selected(id)}
              data-testid={testId ? `${testId}-${id}` : undefined}
              onChange={(e) => onToggle(id, e.target.checked)}
            />
            <Icon size={14} />
            <span>{CHANNEL_NAMES[id]}</span>
          </label>
        );
      })}
      {onManage && channels ? (
        <button type="button" className="chn-chip chn-chip-add" onClick={onManage}>
          <Plus size={14} aria-hidden="true" />
          {t('chan.manage')}
        </button>
      ) : null}
    </div>
  );
}
