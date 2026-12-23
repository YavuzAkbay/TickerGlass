import type { DeliveryChannel } from '@tickerglass/alerts';
import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useAlerts } from '../alerts/store';
import { getAlertChannels, testAlertChannel, type AlertChannels } from '../api/alerts';
import { getChannelConfigs, removeChannelConfig, type ChannelConfig } from '../api/channels';
import { errorMessage } from '../api/client';
import { useIsAdmin } from '../auth/access';
import { useT } from '../i18n';
import { BusyIcon, Group } from '../settings/serverUi';
import { ErrorBox } from '../ui/ErrorBox';
import { confirmDialog } from '../ui/Prompt';
import { Reveal } from '../ui/Reveal';
import { Skeleton } from '../ui/Skeleton';
import { toast } from '../ui/Toast';
import { ChannelForm } from './ChannelForm';
import { CHANNEL_ICONS } from './icons';
import { CHANNEL_IDS, CHANNEL_NAMES, destination, isConnected } from './model';
import './channels.css';

/** The pickers (alert dialog, filing alerts, screens) read the channels from the alerts store. */
const refreshPickers = () =>
  getAlertChannels().then(
    (channels) => useAlerts.setState({ channels }),
    () => undefined,
  );

/** Settings → Channels: where alerts and the digest are delivered. */
export function ChannelsTab() {
  const admin = useIsAdmin();
  return admin ? <AdminChannels /> : <ChannelList />;
}

/** What someone without admin rights sees: the server's channels, read-only. */
function ChannelList() {
  const t = useT();
  const [channels, setChannels] = useState<AlertChannels | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    getAlertChannels({ signal: ac.signal }).then(setChannels, (err: unknown) => {
      if (!ac.signal.aborted) setError(errorMessage(err));
    });
    return () => ac.abort();
  }, [reloads]);
  if (error)
    return (
      <ErrorBox
        message={error}
        retry={() => {
          setError(null);
          setReloads((n) => n + 1);
        }}
      />
    );
  if (!channels) return <Skeleton />;
  const on = CHANNEL_IDS.filter((id) => isConnected(channels, id));
  return (
    <>
      <p className="chn-intro">{t('chan.intro.user')}</p>
      {on.length ? (
        <Group title={t('chan.group.connected')}>
          {on.map((id) => (
            <div className="chn-row" key={id}>
              <Identity id={id} detail={t(`chan.${id}.blurb`)} on />
            </div>
          ))}
        </Group>
      ) : (
        <p className="chn-intro">{t('chan.none.user')}</p>
      )}
    </>
  );
}

function AdminChannels() {
  const [all, setAll] = useState<ChannelConfig[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    getChannelConfigs({ signal: ac.signal }).then(setAll, (err: unknown) => {
      if (!ac.signal.aborted) setError(errorMessage(err));
    });
    return () => ac.abort();
  }, [reloads]);
  if (error && !all)
    return (
      <ErrorBox
        message={error}
        retry={() => {
          setError(null);
          setReloads((n) => n + 1);
        }}
      />
    );
  if (!all) return <Skeleton />;
  return (
    <ChannelsView
      all={all}
      onChange={(next) => {
        setAll(next);
        void refreshPickers();
      }}
    />
  );
}

/** Exported for tests: the admin's list. */
export function ChannelsView({
  all,
  onChange,
}: {
  all: ChannelConfig[];
  onChange: (all: ChannelConfig[]) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState<DeliveryChannel | null>(null);
  // A channel stays in its group while its form is open, so the form does not jump away.
  const [held, setHeld] = useState<DeliveryChannel | null>(null);
  const rows = CHANNEL_IDS.flatMap((id) => all.find((c) => c.id === id) ?? []);
  const isOn = (c: ChannelConfig) => (held === c.id ? false : c.configured);
  const toggle = (c: ChannelConfig) => {
    const next = open === c.id ? null : c.id;
    setOpen(next);
    setHeld(next && !c.configured ? next : null);
  };
  const close = () => {
    setOpen(null);
    setHeld(null);
  };
  const groups = [
    { title: t('chan.group.connected'), list: rows.filter(isOn) },
    { title: t('chan.group.available'), list: rows.filter((c) => !isOn(c)) },
  ];
  return (
    <>
      <p className="chn-intro">{t('chan.intro')}</p>
      {groups.map((g) =>
        g.list.length ? (
          <Group key={g.title} title={g.title}>
            {g.list.map((c) => (
              <ChannelRow
                key={c.id}
                cfg={c}
                open={open === c.id}
                onToggle={() => toggle(c)}
                onClose={close}
                onChange={onChange}
              />
            ))}
          </Group>
        ) : null,
      )}
    </>
  );
}

function Identity({ id, detail, on }: { id: DeliveryChannel; detail: string; on: boolean }) {
  const Icon = CHANNEL_ICONS[id];
  return (
    <>
      <span className={`srv-tile${on ? '' : ' chn-tile-off'}`} aria-hidden="true">
        <Icon size={17} />
      </span>
      <span className="srv-lead-text">
        <span className="srv-lead-title">{CHANNEL_NAMES[id]}</span>
        <span className="srv-hint chn-detail">{detail}</span>
      </span>
    </>
  );
}

function ChannelRow({
  cfg,
  open,
  onToggle,
  onClose,
  onChange,
}: {
  cfg: ChannelConfig;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onChange: (all: ChannelConfig[]) => void;
}) {
  const t = useT();
  const name = CHANNEL_NAMES[cfg.id];
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState<'test' | 'remove' | null>(null);
  const env = cfg.source === 'env';
  const where = cfg.configured ? destination(cfg) : null;
  const detail = env
    ? t('chan.env')
    : cfg.configured
      ? where
        ? cfg.id === 'telegram'
          ? t('chan.telegram.to', { chat: where })
          : where
        : t('chan.on')
      : t(`chan.${cfg.id}.blurb`);

  const done = () => {
    onClose();
    toggleRef.current?.focus();
  };
  const test = async () => {
    setBusy('test');
    try {
      await testAlertChannel(cfg.id);
      toast(t('chan.testSent', { name }), 'success');
    } catch (err) {
      toast(t('chan.testFailed', { error: errorMessage(err) }), 'error', 8000);
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    const yes = await confirmDialog({
      title: t('chan.remove.title', { name }),
      message: t('chan.remove.message', { name }),
      okLabel: t('chan.remove'),
      danger: true,
    });
    if (!yes) return;
    setBusy('remove');
    try {
      const next = await removeChannelConfig(cfg.id);
      onClose();
      onChange(next);
    } catch (err) {
      toast(errorMessage(err), 'error', 6000);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="chn-item" data-testid={`chan-${cfg.id}`}>
      <div className="chn-row">
        <Identity id={cfg.id} detail={detail} on={cfg.configured} />
        <div className="srv-lead-actions">
          {cfg.configured ? (
            <button
              type="button"
              className="io-btn"
              aria-label={t('chan.test.of', { name })}
              disabled={busy !== null}
              onClick={() => void test()}
            >
              {busy === 'test' ? <BusyIcon icon={ChevronDown} busy /> : null}
              {t('chan.test')}
            </button>
          ) : null}
          {env ? null : (
            <button
              ref={toggleRef}
              type="button"
              className="io-btn"
              aria-expanded={open}
              aria-label={t(cfg.configured ? 'chan.edit.of' : 'chan.setUp.of', { name })}
              onClick={onToggle}
            >
              {t(cfg.configured ? 'chan.edit' : 'chan.setUp')}
            </button>
          )}
        </div>
      </div>
      <Reveal open={open}>
        <div className="chn-panel">
          <ChannelForm cfg={cfg} onSaved={onChange} onDone={done} onCancel={done} />
          {cfg.source === 'app' ? (
            <button
              type="button"
              className="chn-remove"
              disabled={busy !== null}
              onClick={() => void remove()}
            >
              {t('chan.remove')}
            </button>
          ) : null}
        </div>
      </Reveal>
    </div>
  );
}
