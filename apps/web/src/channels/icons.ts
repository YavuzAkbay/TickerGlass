import type { DeliveryChannel } from '@tickerglass/alerts';
import { BellRing, Hash, Mail, MessagesSquare, Radio, Send, Share2, Webhook } from 'lucide-react';
import type { ComponentType } from 'react';

export const CHANNEL_ICONS: Record<
  DeliveryChannel,
  ComponentType<{ size?: number; className?: string }>
> = {
  telegram: Send,
  email: Mail,
  ntfy: BellRing,
  slack: Hash,
  mattermost: MessagesSquare,
  gotify: Radio,
  apprise: Share2,
  webhook: Webhook,
};
