import { ChevronRight, LoaderCircle } from 'lucide-react';
import type { AlertChannels } from '../api/alerts';
import {
  DIGEST_SECTIONS,
  type DigestEdition,
  type DigestEntry,
  type DigestPreview,
  type DigestPrefs,
  type DigestSection,
} from '../api/digest';
import { useIsAdmin } from '../auth/access';
import { ChannelChips } from '../channels/ChannelChips';
import { Check, Row, Section, Setting } from '../dialogs/controls';
import { type MessageKey } from '../i18n';
import { ErrorBox } from '../ui/ErrorBox';
import { Reveal } from '../ui/Reveal';
import { Skeleton } from '../ui/Skeleton';
import { DigestContent } from './DigestContent';
import { formatDay, withChannel, withList } from './model';
import { useDigest } from './useDigest';
import './digest.css';

export type T = (key: MessageKey, params?: Record<string, string | number>) => string;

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
  /** A sent digest waits for its AI summary on the server. */
  writing: boolean;
  error: string | null;
  onEdition: (e: DigestEdition) => void;
  onChange: (next: DigestPrefs) => void;
  onTimeDraft: (v: string) => void;
  onTimeCommit: () => void;
  onWebhookDraft: (v: string) => void;
  onWebhookCommit: () => void;
  onPreview: () => void;
  onSend: () => void;
  /** Opens the channel settings (admins only). */
  onManageChannels?: (() => void) | undefined;
}

const SECTION_KEYS: Record<DigestSection, MessageKey> = {
  market: 'digest.section.market',
  movers: 'digest.section.movers',
  highs: 'digest.section.highs',
  earnings: 'digest.section.earnings',
  macro: 'digest.section.macro',
  alerts: 'digest.section.alerts',
  holdings: 'digest.section.holdings',
};

export function DigestView(p: DigestViewProps) {
  const { t, prefs } = p;
  const editionLabel = (e: DigestEdition) =>
    t(e === 'close' ? 'digest.edition.close' : 'digest.edition.preopen');
  return (
    <>
      <Section title={t('digest.editions')}>
        <p className="dlg-note dg-intro">{t('digest.intro')}</p>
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
          <div className="dg-field">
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
            <Reveal open={!!p.timeError}>
              <span className="dg-field-error" role="alert">
                {p.timeError}
              </span>
            </Reveal>
          </div>
        </Row>
      </Section>
      <Section title={t('digest.sendTo')}>
        {p.channels === null ? (
          <Skeleton />
        ) : (
          <ChannelChips
            channels={p.channels}
            selected={(c) => prefs.channels.includes(c)}
            onToggle={(c, on) =>
              p.onChange({ ...prefs, channels: withChannel(prefs.channels, c, on) })
            }
            onManage={p.onManageChannels}
            label={t('digest.sendTo')}
          />
        )}
        <p className="dlg-note dg-shared">{t('digest.shared')}</p>
        <Row label={t('digest.webhook')} htmlFor="digest-webhook">
          <div className="dg-field dg-field-wide">
            <input
              id="digest-webhook"
              type="url"
              className="io-input"
              placeholder={t('digest.webhook.optional')}
              value={p.webhookDraft}
              aria-invalid={p.webhookError ? true : undefined}
              onChange={(e) => p.onWebhookDraft(e.target.value)}
              onBlur={p.onWebhookCommit}
            />
            <Reveal open={!!p.webhookError}>
              <span className="dg-field-error" role="alert">
                {p.webhookError}
              </span>
            </Reveal>
          </div>
        </Row>
      </Section>
      <Section title={t('digest.include')}>
        {DIGEST_SECTIONS.map((key) => (
          <Setting
            key={key}
            // Prefs saved before the macro section existed have no key: it is on by default.
            checked={prefs.sections[key] ?? key === 'macro'}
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
        <div className="dg-try">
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
            <button
              type="button"
              className="io-btn"
              disabled={p.busy !== null}
              onClick={p.onPreview}
            >
              {p.busy === 'preview' && (
                <LoaderCircle size={14} className="io-spin" aria-hidden="true" />
              )}
              {t('digest.preview')}
            </button>
            <button
              type="button"
              className="io-btn"
              disabled={p.busy !== null || p.saving || p.writing}
              onClick={p.onSend}
            >
              {(p.busy === 'send' || p.writing) && (
                <LoaderCircle size={14} className="io-spin" aria-hidden="true" />
              )}
              {t('digest.sendNow')}
            </button>
          </div>
        </div>
        <Reveal open={p.writing}>
          <p className="dlg-note dg-writing" role="status">
            {t('digest.writing')}
          </p>
        </Reveal>
        <Reveal open={!!p.error}>
          <div className="dg-error" role="alert">
            {p.error}
          </div>
        </Reveal>
        <Reveal open={!!p.preview}>
          {p.preview && (
            <div className="dg-preview">
              <div className="dg-preview-head">{p.preview.subject}</div>
              {p.preview.content ? (
                <DigestContent content={p.preview.content} label={t('digest.previewBody')} />
              ) : (
                <pre className="dg-body" aria-label={t('digest.previewBody')}>
                  {p.preview.body}
                </pre>
              )}
              {p.preview.aiSkipped && <div className="dg-preview-note">{t('digest.aiLater')}</div>}
            </div>
          )}
        </Reveal>
      </Section>
      <Section title={t('digest.history')}>
        {p.history.length === 0 && <p className="dlg-note">{t('digest.history.empty')}</p>}
        {p.history.map((d) => (
          <details key={d.id} className="dg-entry">
            <summary>
              <ChevronRight size={14} className="dg-chevron" aria-hidden="true" />
              <span>{`${editionLabel(d.edition)} · ${formatDay(d.day)}`}</span>
              <span className="dg-status">{statusText(t, d)}</span>
            </summary>
            {d.content ? (
              <DigestContent content={d.content} />
            ) : (
              <pre className="dg-body io-enter">{d.body}</pre>
            )}
          </details>
        ))}
      </Section>
    </>
  );
}

export function statusText(t: T, d: DigestEntry): string {
  if (d.status === 'empty') return t('digest.status.empty');
  if (d.status === 'nochannel') return t('digest.status.nochannel');
  const failed = d.deliveries.filter((x) => x.status === 'failed').length;
  if (failed > 0) return t('digest.status.failed', { count: failed });
  if (d.deliveries.some((x) => x.status === 'pending')) return t('digest.status.pending');
  return t('digest.status.sent');
}

/** Settings → Digest (docs/digest.md). */
export function DigestTab({ onManageChannels }: { onManageChannels: () => void }) {
  const admin = useIsAdmin();
  const { view, loadError, retry } = useDigest();
  if (!view) return loadError ? <ErrorBox message={loadError} retry={retry} /> : <Skeleton />;
  return <DigestView {...view} onManageChannels={admin ? onManageChannels : undefined} />;
}
