import type { AlertNotify, DeliveryChannel } from '@tickerglass/alerts';
import { useState } from 'react';
import * as alertsApi from '../api/alerts';
import { errorMessage } from '../api/client';
import { Check, Row, Section } from '../dialogs/controls';
import { toast } from '../ui/Toast';
import '../dialogs/dialogs.css';
import { browserPermission, requestBrowserPermission } from './notify';
import { readAlertPrefs } from './prefs';
import { playSound } from './sound';

/** Where an alert is delivered: in-app toast / sound / browser plus the server channels. */
export function NotifyPicker({
  notify: n,
  onChange,
  channels,
  compact = false,
  idPrefix = 'alert',
}: {
  notify: AlertNotify;
  onChange: (notify: AlertNotify) => void;
  channels: alertsApi.AlertChannels | null;
  /** Popovers: no "Send test" / "Preview" buttons. */
  compact?: boolean;
  /** Prefix of element ids, unique per mounted picker. */
  idPrefix?: string;
}) {
  const [testing, setTesting] = useState<string | null>(null);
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

  const test = async (channel: DeliveryChannel) => {
    setTesting(channel);
    try {
      await alertsApi.testAlertChannel(
        channel,
        channel === 'webhook' ? n.webhookUrl?.trim() || undefined : undefined,
      );
      toast(`Test sent to ${channel}`, 'success');
    } catch (err) {
      toast(`Test failed: ${errorMessage(err)}`, 'error');
    } finally {
      setTesting(null);
    }
  };

  const testLink = (channel: DeliveryChannel) =>
    compact ? null : (
      <button
        type="button"
        className="io-btn"
        disabled={testing !== null}
        onClick={() => void test(channel)}
      >
        Send test
      </button>
    );
  const hint = (ok: boolean | undefined, text: string) =>
    ok === false ? <span className="dlg-number-suffix">{text}</span> : null;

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
      <Section title="Delivery">
        <div className="dlg-row">
          <Check checked={n.webhook} label="Webhook" onChange={(webhook) => setN({ webhook })} />
          {testLink('webhook')}
        </div>
        {n.webhook ? (
          <>
            <Row label="URL" htmlFor={`${idPrefix}-webhook-url`}>
              <input
                id={`${idPrefix}-webhook-url`}
                className="io-input"
                value={n.webhookUrl ?? ''}
                placeholder={channels?.webhook.url ?? 'https://…'}
                spellCheck={false}
                onChange={(e) => setN({ webhookUrl: e.target.value })}
              />
            </Row>
            <Check
              checked={n.webhookRaw}
              label="Send the message text as the body"
              onChange={(webhookRaw) => setN({ webhookRaw })}
            />
            {hint(
              channels ? channels.webhook.configured || !!n.webhookUrl?.trim() : undefined,
              'No default URL (set ALERTS_WEBHOOK_URL), enter one above.',
            )}
          </>
        ) : null}
        <div className="dlg-row">
          <Check
            checked={n.telegram}
            label="Telegram"
            onChange={(telegram) => setN({ telegram })}
          />
          {testLink('telegram')}
          {hint(channels?.telegram.configured, 'Not configured (set TELEGRAM_BOT_TOKEN…)')}
        </div>
        <div className="dlg-row">
          <Check checked={n.email} label="Email" onChange={(email) => setN({ email })} />
          {testLink('email')}
          {hint(channels?.email.configured, 'Not configured (set the SMTP_… variables)')}
        </div>
        <div className="dlg-row">
          <Check checked={n.ntfy} label="ntfy" onChange={(ntfy) => setN({ ntfy })} />
          {testLink('ntfy')}
          {hint(channels?.ntfy?.configured, 'Not configured (set NTFY_URL)')}
        </div>
        <div className="dlg-row">
          <Check checked={n.gotify} label="Gotify" onChange={(gotify) => setN({ gotify })} />
          {testLink('gotify')}
          {hint(channels?.gotify?.configured, 'Not configured (set GOTIFY_URL and GOTIFY_TOKEN)')}
        </div>
        <div className="dlg-row">
          <Check checked={n.apprise} label="Apprise" onChange={(apprise) => setN({ apprise })} />
          {testLink('apprise')}
          {hint(channels?.apprise?.configured, 'Not configured (set APPRISE_URL)')}
        </div>
        <div className="dlg-row">
          <Check checked={n.slack} label="Slack" onChange={(slack) => setN({ slack })} />
          {testLink('slack')}
          {hint(channels?.slack?.configured, 'Not configured (set SLACK_WEBHOOK_URL)')}
        </div>
        <div className="dlg-row">
          <Check
            checked={n.mattermost}
            label="Mattermost"
            onChange={(mattermost) => setN({ mattermost })}
          />
          {testLink('mattermost')}
          {hint(channels?.mattermost?.configured, 'Not configured (set MATTERMOST_WEBHOOK_URL)')}
        </div>
      </Section>
    </>
  );
}
