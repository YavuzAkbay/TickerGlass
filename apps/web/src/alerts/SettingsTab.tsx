/** Settings -> Alerts tab (docs/alerts.md §5.6). Changes apply immediately (`alerts.prefs`). */
import { useState } from 'react';
import { useIsAdmin } from '../auth/access';
import { CHANNEL_IDS, CHANNEL_NAMES, isConnected } from '../channels/model';
import { Row, Section, Setting } from '../dialogs/controls';
import { useT } from '../i18n';
import { toast } from '../ui/Toast';
import { browserPermission, requestBrowserPermission, type NotifPermission } from './notify';
import { SOUND_NAMES, useAlertPrefs, type SoundName } from './prefs';
import { playSound } from './sound';
import { useAlerts } from './store';
import '../channels/channels.css';

const PERMISSION_TEXT: Record<NotifPermission, string> = {
  granted: 'Allowed',
  default: 'Not asked yet',
  denied: 'Blocked by the browser',
  unsupported: 'Not supported by this browser',
};

export function AlertsSettingsTab({ onManageChannels }: { onManageChannels: () => void }) {
  const t = useT();
  const admin = useIsAdmin();
  const prefs = useAlertPrefs();
  const [permission, setPermission] = useState<NotifPermission>(browserPermission);
  const channels = useAlerts((st) => st.channels);
  const connected = CHANNEL_IDS.filter((id) => isConnected(channels, id));

  return (
    <>
      <Section title="On the chart">
        <Setting
          checked={prefs.lines}
          label="Show lines for active price alerts"
          onChange={(lines) => prefs.set({ lines })}
        />
        <Setting
          checked={prefs.markers}
          label="Show markers for fired alerts"
          onChange={(markers) => prefs.set({ markers })}
        />
      </Section>
      <Section title="Notifications">
        <Row label="Sound" htmlFor="set-alert-sound">
          <select
            id="set-alert-sound"
            className="io-input dlg-select"
            value={prefs.sound}
            onChange={(e) => prefs.set({ sound: e.target.value as SoundName })}
          >
            {SOUND_NAMES.map((n) => (
              <option key={n} value={n}>
                {n[0]!.toUpperCase() + n.slice(1)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="io-btn"
            onClick={() => {
              if (!playSound(prefs.sound, prefs.volume)) toast('Sound is muted or unavailable');
            }}
          >
            Preview
          </button>
        </Row>
        <Row label="Volume" htmlFor="set-alert-volume">
          <input
            id="set-alert-volume"
            type="range"
            min={0}
            max={100}
            value={Math.round(prefs.volume * 100)}
            onChange={(e) => prefs.set({ volume: Number(e.target.value) / 100 })}
          />
        </Row>
        <Row label="Hide toasts after" htmlFor="set-alert-toast">
          <input
            id="set-alert-toast"
            type="number"
            min={0}
            max={600}
            className="io-input"
            value={Math.round(prefs.toastMs / 1000)}
            onChange={(e) => {
              const s = Number(e.target.value);
              if (Number.isFinite(s)) prefs.set({ toastMs: s * 1000 });
            }}
          />
          <span className="dlg-number-suffix">seconds (0 keeps them)</span>
        </Row>
        <Row label="Browser notifications">
          <span>{PERMISSION_TEXT[permission]}</span>
          {(permission === 'default' || permission === 'denied') && (
            <button
              type="button"
              className="io-btn"
              disabled={permission === 'denied'}
              onClick={() => void requestBrowserPermission().then(setPermission)}
            >
              Allow
            </button>
          )}
        </Row>
      </Section>
      <Section title={t('settings.tab.channels')}>
        <Row label={t('chan.connectedTo')}>
          <span className="chn-names">
            {connected.length
              ? connected.map((id) => CHANNEL_NAMES[id]).join(', ')
              : t('chan.noneYet')}
          </span>
          {admin ? (
            <button type="button" className="io-btn" onClick={onManageChannels}>
              {t('chan.manage')}
            </button>
          ) : null}
        </Row>
      </Section>
    </>
  );
}
