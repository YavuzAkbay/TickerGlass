import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../api/client';
import type { AlertChannels } from '../api/alerts';
import { getAlertChannels } from '../api/alerts';
import {
  DIGEST_SECTIONS,
  getDigestHistory,
  getDigestPrefs,
  previewDigest,
  putDigestPrefs,
  sendDigestNow,
  type DigestEdition,
  type DigestEntry,
  type DigestPreview,
  type DigestPrefs,
  type DigestSection,
} from '../api/digest';
import { listWatchlists } from '../api/persistence';
import { Check, Row, Section, Setting } from '../dialogs/controls';
import { useT, type MessageKey } from '../i18n';
import { ErrorBox } from '../ui/ErrorBox';
import { confirmDialog } from '../ui/Prompt';
import { toast } from '../ui/Toast';
import {
  channelLabel,
  configuredChannels,
  formatDay,
  serial,
  validPreopenTime,
  withChannel,
  withList,
} from './model';
import './digest.css';

type T = (key: MessageKey, params?: Record<string, string | number>) => string;

export interface DigestViewProps {
  t: T;
  prefs: DigestPrefs;
  /** The text of the time and webhook fields; saved on blur. */
  timeDraft: string;
  webhookDraft: string;
  timeError: string | null;
  webhookError: string | null;
  /** A save is in flight or queued. */
  saving: boolean;
  channels: AlertChannels | null;
  lists: { id: string; name: string }[];
  history: DigestEntry[];
  preview: DigestPreview | null;
  /** Edition the Preview and Send now buttons act on. */
  edition: DigestEdition;
  busy: 'preview' | 'send' | null;
  error: string | null;
  onEdition: (e: DigestEdition) => void;
  onChange: (next: DigestPrefs) => void;
  onTimeDraft: (v: string) => void;
  onTimeCommit: () => void;
  onWebhookDraft: (v: string) => void;
  onWebhookCommit: () => void;
  onPreview: () => void;
  onSend: () => void;
}

const SECTION_KEYS: Record<DigestSection, MessageKey> = {
  market: 'digest.section.market',
  movers: 'digest.section.movers',
  highs: 'digest.section.highs',
  earnings: 'digest.section.earnings',
  alerts: 'digest.section.alerts',
  holdings: 'digest.section.holdings',
};

export function DigestView(p: DigestViewProps) {
  const { t, prefs } = p;
  const ready = configuredChannels(p.channels);
  const editionLabel = (e: DigestEdition) =>
    t(e === 'close' ? 'digest.edition.close' : 'digest.edition.preopen');
  return (
    <>
      <Section title={t('digest.editions')}>
        <p className="dlg-note">{t('digest.intro')}</p>
        <Setting
          checked={prefs.close}
          label={t('digest.close')}
          hint={t('digest.close.hint')}
          onChange={(close) => p.onChange({ ...prefs, close })}
        />
        <Setting
          checked={prefs.preopen}
          label={t('digest.preopen')}
          hint={t('digest.preopen.hint')}
          onChange={(preopen) => p.onChange({ ...prefs, preopen })}
        />
        <Row label={t('digest.preopenTime')} htmlFor="digest-time">
          <input
            id="digest-time"
            type="time"
            className="io-input"
            max="11:59"
            value={p.timeDraft}
            disabled={!prefs.preopen}
            aria-invalid={p.timeError ? true : undefined}
            onChange={(e) => p.onTimeDraft(e.target.value)}
            onBlur={p.onTimeCommit}
          />
          {p.timeError && (
            <span className="dg-field-error" role="alert">
              {p.timeError}
            </span>
          )}
        </Row>
      </Section>
      <Section title={t('digest.sendTo')}>
        <p className="dlg-note">{t('digest.shared')}</p>
        {p.channels === null && <div>{t('digest.loading')}</div>}
        {p.channels !== null && ready.length === 0 && (
          <p className="dlg-note">{t('digest.noChannels')}</p>
        )}
        {ready.map((c) => (
          <Check
            key={c}
            checked={prefs.channels.includes(c)}
            label={channelLabel(c)}
            onChange={(on) =>
              p.onChange({ ...prefs, channels: withChannel(prefs.channels, c, on) })
            }
          />
        ))}
        <Row label={t('digest.webhook')} htmlFor="digest-webhook">
          <input
            id="digest-webhook"
            type="url"
            className="io-input"
            placeholder="https://"
            value={p.webhookDraft}
            aria-invalid={p.webhookError ? true : undefined}
            onChange={(e) => p.onWebhookDraft(e.target.value)}
            onBlur={p.onWebhookCommit}
          />
          {p.webhookError && (
            <span className="dg-field-error" role="alert">
              {p.webhookError}
            </span>
          )}
        </Row>
      </Section>
      <Section title={t('digest.include')}>
        {DIGEST_SECTIONS.map((key) => (
          <Setting
            key={key}
            checked={prefs.sections[key]}
            label={t(SECTION_KEYS[key])}
            {...(key === 'holdings' ? { hint: t('digest.holdings.hint') } : {})}
            onChange={(on) => p.onChange({ ...prefs, sections: { ...prefs.sections, [key]: on } })}
          />
        ))}
        <Setting
          checked={prefs.ai}
          label={t('digest.ai')}
          hint={t('digest.ai.hint')}
          onChange={(ai) => p.onChange({ ...prefs, ai })}
        />
        <Row label={t('digest.lists')} stacked>
          <div className="dg-lists">
            <Check
              checked={prefs.lists.length === 0}
              label={t('digest.lists.all')}
              onChange={(all) => all && p.onChange({ ...prefs, lists: [] })}
            />
            {p.lists.map((l) => (
              <Check
                key={l.id}
                checked={prefs.lists.includes(l.id)}
                label={l.name}
                onChange={(on) => p.onChange({ ...prefs, lists: withList(prefs.lists, l.id, on) })}
              />
            ))}
          </div>
        </Row>
      </Section>
      <Section title={t('digest.try')}>
        <div className="wl-seg dg-seg" role="radiogroup" aria-label={t('digest.try')}>
          {(['close', 'preopen'] as const).map((e) => (
            <button
              key={e}
              type="button"
              role="radio"
              aria-checked={p.edition === e}
              className={p.edition === e ? 'active' : ''}
              onClick={() => p.onEdition(e)}
            >
              {editionLabel(e)}
            </button>
          ))}
        </div>
        <div className="dg-actions">
          <button type="button" className="io-btn" disabled={p.busy !== null} onClick={p.onPreview}>
            {t('digest.preview')}
          </button>
          <button
            type="button"
            className="io-btn"
            disabled={p.busy !== null || p.saving}
            onClick={p.onSend}
          >
            {t('digest.sendNow')}
          </button>
        </div>
        {p.error && <div role="alert">{p.error}</div>}
        {p.preview && (
          <div className="dg-preview">
            <div className="dg-preview-head">{p.preview.subject}</div>
            <pre className="dg-body" aria-label={t('digest.previewBody')}>
              {p.preview.body}
            </pre>
            {p.preview.aiSkipped && <div className="dg-preview-note">{t('digest.aiLater')}</div>}
          </div>
        )}
      </Section>
      <Section title={t('digest.history')}>
        {p.history.length === 0 && <p className="dlg-note">{t('digest.history.empty')}</p>}
        {p.history.map((d) => (
          <details key={d.id} className="dg-entry">
            <summary>
              <span>{`${editionLabel(d.edition)} · ${formatDay(d.day)}`}</span>
              <span className="dg-status">{statusText(t, d)}</span>
            </summary>
            <pre className="dg-body">{d.body}</pre>
          </details>
        ))}
      </Section>
    </>
  );
}

function statusText(t: T, d: DigestEntry): string {
  if (d.status === 'nochannel') return t('digest.status.nochannel');
  const failed = d.deliveries.filter((x) => x.status === 'failed').length;
  if (failed > 0) return t('digest.status.failed', { count: failed });
  if (d.deliveries.some((x) => x.status === 'pending')) return t('digest.status.pending');
  return t('digest.status.sent');
}

/** Settings → Digest (docs/digest.md). Changes are saved as they are made, one at a time. */
export function DigestTab() {
  const t = useT();
  const [prefs, setPrefs] = useState<DigestPrefs | null>(null);
  const [channels, setChannels] = useState<AlertChannels | null>(null);
  const [lists, setLists] = useState<{ id: string; name: string }[]>([]);
  const [history, setHistory] = useState<DigestEntry[]>([]);
  const [preview, setPreview] = useState<DigestPreview | null>(null);
  const [edition, setEdition] = useState<DigestEdition>('close');
  const [busy, setBusy] = useState<'preview' | 'send' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [timeDraft, setTimeDraft] = useState('08:30');
  const [webhookDraft, setWebhookDraft] = useState('');
  const [timeError, setTimeError] = useState<string | null>(null);
  const [webhookError, setWebhookError] = useState<string | null>(null);
  const [saving, setSaving] = useState(0);
  const queue = useRef(serial());
  // Counts saves started: only the newest one's answer is applied.
  const latest = useRef(0);

  const adopt = (next: DigestPrefs) => {
    setPrefs(next);
    setTimeDraft(next.preopenTime);
    setWebhookDraft(next.webhookUrl ?? '');
  };

  useEffect(() => {
    const ac = new AbortController();
    const o = { signal: ac.signal };
    const fail = (err: unknown) => {
      if (!ac.signal.aborted) setLoadError(errorMessage(err));
    };
    getDigestPrefs(o).then(adopt, fail);
    getAlertChannels(o).then(setChannels, fail);
    listWatchlists(o).then((rows) => setLists(rows.map((w) => ({ id: w.id, name: w.name }))), fail);
    getDigestHistory(20, o).then(setHistory, fail);
    return () => ac.abort();
  }, [reloads]);

  if (loadError && !prefs) {
    return (
      <ErrorBox
        message={loadError}
        retry={() => {
          setLoadError(null);
          setReloads((n) => n + 1);
        }}
      />
    );
  }
  if (!prefs) return <div>{t('digest.loading')}</div>;

  const change = (next: DigestPrefs, field?: 'time' | 'webhook') => {
    const mine = ++latest.current;
    setPrefs(next);
    setPreview(null);
    setError(null);
    if (field === 'time') setTimeError(null);
    if (field === 'webhook') setWebhookError(null);
    setSaving((n) => n + 1);
    void queue
      .current(() => putDigestPrefs(next))
      .then(
        (saved) => {
          if (mine === latest.current) adopt(saved);
        },
        async (err: unknown) => {
          const message = errorMessage(err);
          if (field === 'webhook') setWebhookError(message);
          else if (field === 'time') setTimeError(message);
          else toast(t('digest.saveFail', { error: message }), 'error');
          // What the server holds is the truth again.
          try {
            const server = await getDigestPrefs();
            setPrefs(server);
            if (field !== 'time') setTimeDraft(server.preopenTime);
            if (field !== 'webhook') setWebhookDraft(server.webhookUrl ?? '');
          } catch {
            // Offline: keep what is shown; the next save or reload settles it.
          }
        },
      )
      .finally(() => setSaving((n) => n - 1));
  };
  const commitTime = () => {
    if (timeDraft === prefs.preopenTime) return;
    if (!validPreopenTime(timeDraft)) {
      setTimeError(t('digest.timeRange'));
      return;
    }
    change({ ...prefs, preopenTime: timeDraft }, 'time');
  };
  const commitWebhook = () => {
    const url = webhookDraft.trim() || null;
    if (url === prefs.webhookUrl) return;
    change({ ...prefs, webhookUrl: url }, 'webhook');
  };
  const run = async (kind: 'preview' | 'send') => {
    if (kind === 'send') {
      const yes = await confirmDialog({
        title: t('digest.confirm.title'),
        message: t('digest.confirm.message', {
          edition: t(edition === 'close' ? 'digest.edition.close' : 'digest.edition.preopen'),
        }),
        okLabel: t('digest.sendNow'),
      });
      if (!yes) return;
    }
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'preview') setPreview(await previewDigest(edition));
      else {
        await sendDigestNow(edition);
        toast(t('digest.sent'), 'success');
        setHistory(await getDigestHistory(20));
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <DigestView
      t={t}
      prefs={prefs}
      timeDraft={timeDraft}
      webhookDraft={webhookDraft}
      timeError={timeError}
      webhookError={webhookError}
      saving={saving > 0}
      channels={channels}
      lists={lists}
      history={history}
      preview={preview}
      edition={edition}
      busy={busy}
      error={error}
      onEdition={(e) => {
        setEdition(e);
        setPreview(null);
      }}
      onChange={change}
      onTimeDraft={setTimeDraft}
      onTimeCommit={commitTime}
      onWebhookDraft={setWebhookDraft}
      onWebhookCommit={commitWebhook}
      onPreview={() => void run('preview')}
      onSend={() => void run('send')}
    />
  );
}
