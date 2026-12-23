import { ChevronDown, Copy, ExternalLink, Eye, EyeOff, RefreshCw } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import {
  findTelegramChats,
  saveChannelConfig,
  type ChannelConfig,
  type TelegramChat,
} from '../api/channels';
import { testAlertChannel } from '../api/alerts';
import { errorMessage } from '../api/client';
import { Segmented } from '../dialogs/controls';
import { useT, type MessageKey } from '../i18n';
import { BusyIcon } from '../settings/serverUi';
import { Reveal } from '../ui/Reveal';
import { toast } from '../ui/Toast';
import {
  complete,
  CHANNEL_NAMES,
  FIELDS,
  initialDraft,
  mailProvider,
  MAIL_PROVIDERS,
  randomTopic,
  SMTP_FIELDS,
  toValues,
  type FieldDef,
  type MailProvider,
} from './model';

const HELP_LINKS: Partial<Record<ChannelConfig['id'], { url: string; label: MessageKey }>> = {
  telegram: { url: 'https://t.me/BotFather', label: 'chan.telegram.link' },
  ntfy: { url: 'https://ntfy.sh/', label: 'chan.ntfy.link' },
  slack: { url: 'https://api.slack.com/messaging/webhooks', label: 'chan.slack.link' },
  mattermost: {
    url: 'https://developers.mattermost.com/integrate/webhooks/incoming/',
    label: 'chan.mattermost.link',
  },
  gotify: { url: 'https://gotify.net/docs/pushmsg', label: 'chan.gotify.link' },
  apprise: { url: 'https://github.com/caronc/apprise-api', label: 'chan.apprise.link' },
};

function OutLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="chn-link" href={href} target="_blank" rel="noreferrer">
      {children}
      <ExternalLink size={12} aria-hidden="true" />
    </a>
  );
}

/** Setup or edit form of one channel. Saving also sends a test message. */
export function ChannelForm({
  cfg,
  onSaved,
  onDone,
  onCancel,
}: {
  cfg: ChannelConfig;
  /** The server took the values: every channel's fresh state. */
  onSaved: (all: ChannelConfig[]) => void;
  /** Saved and the test message went out. */
  onDone: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const uid = useId();
  const [draft, setDraft] = useState(() => initialDraft(cfg));
  const [provider, setProvider] = useState<MailProvider>(() => mailProvider(draft.smtp_host));
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (name: string, value: string) => setDraft((d) => ({ ...d, [name]: value }));

  const fields = cfg.id === 'email' && provider === 'other' ? SMTP_FIELDS : FIELDS[cfg.id];
  const values = toValues(cfg, draft, provider);
  const link = HELP_LINKS[cfg.id];

  const submit = async () => {
    setBusy(true);
    setError(null);
    let saved = false;
    try {
      onSaved(await saveChannelConfig(cfg.id, values));
      saved = true;
      await testAlertChannel(cfg.id);
      toast(t('chan.connected.toast', { name: CHANNEL_NAMES[cfg.id] }), 'success');
      onDone();
    } catch (err) {
      const text = errorMessage(err);
      setError(saved ? t('chan.testFailedSaved', { error: text }) : text);
    } finally {
      setBusy(false);
    }
  };

  const field = (f: FieldDef) => {
    const id = `${uid}-${f.name}`;
    const saved = cfg.fields.find((x) => x.name === f.name);
    const keeps = !!f.secret && !!saved?.set;
    const visible = !f.secret || shown[f.name] === true;
    return (
      <div className="chn-field" key={f.name}>
        <label htmlFor={id}>{t(f.label)}</label>
        <div className="chn-input">
          {f.options ? (
            <select
              id={id}
              className="io-input"
              value={draft[f.name] ?? ''}
              onChange={(e) => set(f.name, e.target.value)}
            >
              {f.options.map(([v, l]) => (
                <option key={v} value={v}>
                  {t(l)}
                </option>
              ))}
            </select>
          ) : (
            <input
              id={id}
              className="io-input"
              type={visible ? 'text' : 'password'}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={
                keeps
                  ? saved?.hint
                    ? t('chan.savedHint', { hint: saved.hint })
                    : t('chan.saved')
                  : f.name === 'smtp_to'
                    ? draft.smtp_from || f.placeholder
                    : f.placeholder
              }
              value={draft[f.name] ?? ''}
              onChange={(e) => set(f.name, e.target.value)}
            />
          )}
          {f.secret && draft[f.name] ? (
            <button
              type="button"
              className="io-icon-btn"
              aria-label={t(visible ? 'chan.hide' : 'chan.show', { field: t(f.label) })}
              onClick={() => setShown((s) => ({ ...s, [f.name]: !visible }))}
            >
              {visible ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          ) : null}
          {f.name === 'ntfy_topic' ? (
            <>
              <button
                type="button"
                className="io-icon-btn"
                aria-label={t('chan.ntfy.copy')}
                title={t('chan.ntfy.copy')}
                onClick={() => void copy(draft.ntfy_topic ?? '', t)}
              >
                <Copy size={15} />
              </button>
              <button
                type="button"
                className="io-icon-btn"
                aria-label={t('chan.ntfy.new')}
                title={t('chan.ntfy.new')}
                onClick={() => set('ntfy_topic', randomTopic())}
              >
                <RefreshCw size={15} />
              </button>
            </>
          ) : null}
        </div>
        {f.help ? <span className="srv-hint">{t(f.help)}</span> : null}
        {f.name === 'smtp_password' && provider !== 'other' ? (
          <OutLink href={MAIL_PROVIDERS[provider].passwordUrl}>
            {t('chan.email.getPassword', { name: MAIL_PROVIDERS[provider].name })}
          </OutLink>
        ) : null}
        {f.name === 'telegram_chat_id' ? (
          <ChatFinder
            token={draft.telegram_bot_token?.trim() || null}
            ready={!!draft.telegram_bot_token?.trim() || !!cfg.fields[0]?.set}
            chosen={draft.telegram_chat_id ?? ''}
            onPick={(chat) => set('telegram_chat_id', chat)}
          />
        ) : null}
      </div>
    );
  };

  const extra = fields.filter((f) => f.more);
  return (
    <form
      className="chn-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {cfg.id === 'email' ? (
        <Segmented
          fill
          value={provider}
          onChange={setProvider}
          options={[
            ...Object.entries(MAIL_PROVIDERS).map(
              ([id, p]) => [id, p.name] as [MailProvider, string],
            ),
            ['other', t('chan.email.other')],
          ]}
        />
      ) : (
        <p className="srv-hint">
          {t(`chan.${cfg.id}.how`)}{' '}
          {link ? <OutLink href={link.url}>{t(link.label)}</OutLink> : null}
        </p>
      )}
      {fields.filter((f) => !f.more).map(field)}
      {extra.length ? (
        <>
          <button
            type="button"
            className="chn-more"
            aria-expanded={more}
            onClick={() => setMore(!more)}
          >
            <ChevronDown size={14} aria-hidden="true" />
            {t('chan.more')}
          </button>
          <Reveal open={more}>
            <div className="chn-extra">{extra.map(field)}</div>
          </Reveal>
        </>
      ) : null}
      <Reveal open={!!error}>
        <div className="chn-error" role="alert">
          {error}
        </div>
      </Reveal>
      <div className="chn-actions">
        <button type="button" className="io-btn" disabled={busy} onClick={onCancel}>
          {t('chan.cancel')}
        </button>
        <button
          type="submit"
          className="io-btn io-btn-primary"
          disabled={busy || !complete(cfg, values)}
        >
          {busy ? <BusyIcon icon={RefreshCw} busy /> : null}
          {t('chan.saveTest')}
        </button>
      </div>
    </form>
  );
}

async function copy(text: string, t: ReturnType<typeof useT>) {
  try {
    await navigator.clipboard.writeText(text);
    toast(t('chan.copied'), 'success');
  } catch {
    toast(t('chan.copyFailed'), 'error');
  }
}

/** Looks up who wrote to the bot, so nobody has to find a numeric chat ID by hand. */
function ChatFinder({
  token,
  ready,
  chosen,
  onPick,
}: {
  token: string | null;
  ready: boolean;
  chosen: string;
  onPick: (id: string) => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<TelegramChat[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const find = async () => {
    setBusy(true);
    setError(null);
    try {
      const { chats } = await findTelegramChats(token);
      setFound(chats);
      if (chats.length === 1) onPick(chats[0]!.id);
    } catch (err) {
      setFound(null);
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="chn-finder">
      <div className="chn-finder-line">
        <span className="srv-hint">{t('chan.telegram.find.help')}</span>
        <button
          type="button"
          className="io-btn"
          disabled={!ready || busy}
          onClick={() => void find()}
        >
          {busy ? <BusyIcon icon={RefreshCw} busy /> : null}
          {t('chan.telegram.find')}
        </button>
      </div>
      <Reveal open={!!found?.length}>
        <div className="chn-chips" role="radiogroup" aria-label={t('chan.telegram.chat')}>
          {found?.map((c) => (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={chosen === c.id}
              className="chn-chip"
              onClick={() => onPick(c.id)}
            >
              {c.title || c.id}
            </button>
          ))}
        </div>
      </Reveal>
      <Reveal open={!!error || found?.length === 0}>
        <div className={error ? 'chn-error' : 'srv-hint'} role="status">
          {error ?? t('chan.telegram.find.none')}
        </div>
      </Reveal>
    </div>
  );
}
