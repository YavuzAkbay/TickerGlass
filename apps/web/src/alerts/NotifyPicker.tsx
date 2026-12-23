import type { AlertNotify } from '@tickerglass/alerts';
import { useState } from 'react';
import * as alertsApi from '../api/alerts';
import { errorMessage } from '../api/client';
import { useIsAdmin } from '../auth/access';
import { ChannelChips } from '../channels/ChannelChips';
import { ChannelsDialog } from '../channels/ChannelsDialog';
import { CHANNEL_NAMES } from '../channels/model';
import { Check, Row, Section } from '../dialogs/controls';
import { useT } from '../i18n';
import { Reveal } from '../ui/Reveal';
import { toast } from '../ui/Toast';
import '../dialogs/dialogs.css';
import { browserPermission, requestBrowserPermission } from './notify';
import { readAlertPrefs } from './prefs';
import { playSound } from './sound';

/** An alert can bring its own webhook address, so a webhook needs no connected channel. */
const ALWAYS = ['webhook'] as const;

/** Where an alert is delivered: in-app toast / sound / browser plus the server channels. */
export function NotifyPicker({
  notify: n,
  onChange,
  channels,
  compact = false,
  idPrefix = 'alert',
  onManage,
}: {
  notify: AlertNotify;
  onChange: (notify: AlertNotify) => void;
  channels: alertsApi.AlertChannels | null;
  /** Popovers: no "Send test" / "Preview" buttons. */
  compact?: boolean;
  /** Prefix of element ids, unique per mounted picker. */
  idPrefix?: string;
  /** Opens the channel settings; by default they open on top (a popover would close). */
  onManage?: () => void;
}) {
  const t = useT();
  const admin = useIsAdmin();
  const [testing, setTesting] = useState(false);
  const [managing, setManaging] = useState(false);
  const setN = (patch: Partial<AlertNotify>) => onChange({ ...n, ...patch });

  const toggleBrowser = async (on: boolean) => {
    if (!on) return setN({ browser: false });
    const perm = browserPermission() === 'granted' ? 'granted' : await requestBrowserPermission();
    if (perm !== 'granted') {
      toast('Browser notifications are not allowed for this site', 'error');
      return;
    }
    setN({ browser: true });
  };

  const webhookReady = !!channels?.webhook.configured || !!n.webhookUrl?.trim();
  const testWebhook = async () => {
    setTesting(true);
    try {
      await alertsApi.testAlertChannel('webhook', n.webhookUrl?.trim() || undefined);
      toast(t('chan.testSent', { name: CHANNEL_NAMES.webhook }), 'success');
    } catch (err) {
      toast(t('chan.testFailed', { error: errorMessage(err) }), 'error');
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      <Section title="In the app">
        <Check
          checked={n.toast}
          label="Show a toast"
          onChange={(toastOn) => setN({ toast: toastOn })}
        />
        <div className="dlg-row">
          <Check checked={n.sound} label="Play a sound" onChange={(sound) => setN({ sound })} />
          {compact ? null : (
            <button
              type="button"
              className="io-btn"
              onClick={() => {
                const p = readAlertPrefs();
                playSound(p.sound, p.volume);
              }}
            >
              Preview
            </button>
          )}
        </div>
        <Check
          checked={n.browser}
          label="Browser notification when the tab is hidden"
          onChange={(on) => void toggleBrowser(on)}
        />
      </Section>
      <Section title={t('chan.sendTo')}>
        <ChannelChips
          channels={channels}
          selected={(c) => n[c]}
          onToggle={(c, on) => setN({ [c]: on })}
          onManage={admin ? (onManage ?? (() => setManaging(true))) : undefined}
          always={ALWAYS}
          label={t('chan.sendTo')}
        />
        <Reveal open={n.webhook}>
          <div className="chn-webhook">
            <Row label={t('chan.webhook.own')} htmlFor={`${idPrefix}-webhook-url`}>
              <input
                id={`${idPrefix}-webhook-url`}
                className="io-input chn-webhook-url"
                value={n.webhookUrl ?? ''}
                placeholder={channels?.webhook.url ?? 'https://'}
                spellCheck={false}
                onChange={(e) => setN({ webhookUrl: e.target.value })}
              />
              {compact ? null : (
                <button
                  type="button"
                  className="io-btn"
                  disabled={testing || !webhookReady}
                  onClick={() => void testWebhook()}
                >
                  {t('chan.test')}
                </button>
              )}
            </Row>
            <Check
              checked={n.webhookRaw}
              label="Send the message text as the body"
              onChange={(webhookRaw) => setN({ webhookRaw })}
            />
            {channels && !webhookReady ? (
              <p className="srv-hint">{t('chan.webhook.needUrl')}</p>
            ) : null}
          </div>
        </Reveal>
      </Section>
      {managing ? <ChannelsDialog onClose={() => setManaging(false)} /> : null}
    </>
  );
}
