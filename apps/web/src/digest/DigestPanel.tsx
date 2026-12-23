import {
  ChevronLeft,
  ChevronRight,
  Moon,
  Newspaper,
  Settings2,
  Sunrise,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DigestEdition, DigestEntry, DigestPrefs, DigestSchedule } from '../api/digest';
import { useIsAdmin } from '../auth/access';
import { ChannelChips } from '../channels/ChannelChips';
import { CHANNEL_NAMES } from '../channels/model';
import { commands } from '../commands/registry';
import { useT } from '../i18n';
import { useUiStore } from '../store/ui';
import { ErrorBox } from '../ui/ErrorBox';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Reveal } from '../ui/Reveal';
import { Skeleton } from '../ui/Skeleton';
import { DigestContent } from './DigestContent';
import { statusText, type T } from './DigestTab';
import { closeText, formatDay, hasDestination, nextDigest, whenText, withChannel } from './model';
import { markDigestsSeen, useDigestPanel, type DigestPanelTab } from './store';
import { useDigest, type DigestState } from './useDigest';
import './digest.css';
import '../alerts/panel/panel.css';

type View = NonNullable<DigestState['view']>;

const EDITION_ICONS = { close: Moon, preopen: Sunrise } as const;
const editionName = (t: T, e: DigestEdition) =>
  t(e === 'close' ? 'digest.close' : 'digest.preopen');

const openSettings = (tab: 'digest' | 'channels') =>
  useUiStore.getState().openDialog('settings', { tab });
const setTab = (tab: DigestPanelTab) => useDigestPanel.setState({ tab });

/** Re-renders now and then, so "today" and the next time stay right in an open panel. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Navigator → Digest: read the digests, and choose when and where they are sent. */
export function DigestPanel() {
  const t = useT();
  const tab = useDigestPanel((s) => s.tab);
  const { view, loadError, retry } = useDigest();
  const newest = view?.history[0];
  useEffect(() => {
    if (tab === 'read' && document.visibilityState === 'visible') markDigestsSeen(newest);
  }, [tab, newest]);

  if (loadError && !(view && view.historyLoaded))
    return <ErrorBox message={loadError} retry={retry} />;
  if (!view || !view.historyLoaded) return <Skeleton />;
  return (
    <div className="al-panel dgp">
      <div className="wl-seg al-tabs" role="tablist" aria-label={t('nav.digest')}>
        {(['read', 'schedule'] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
          >
            {t(id === 'read' ? 'digest.tab.read' : 'digest.tab.schedule')}
          </button>
        ))}
      </div>
      {tab === 'read' ? <ReadTab view={view} /> : <ScheduleTab view={view} />}
    </div>
  );
}

function NextLine({ prefs, schedule }: { prefs: DigestPrefs; schedule: DigestSchedule | null }) {
  const t = useT();
  const now = useNow();
  if (!schedule) return null;
  const next = nextDigest(prefs, schedule);
  const Icon = next ? EDITION_ICONS[next] : Newspaper;
  const when =
    next === 'close'
      ? closeText(t, schedule, now)
      : next === 'preopen'
        ? whenText(t, schedule.preopenAt, now)
        : null;
  return (
    <button type="button" className="dgp-next" onClick={() => setTab('schedule')}>
      <Icon size={14} aria-hidden="true" />
      <span>
        {next && when ? (
          <>
            {t('digest.next')} <strong>{editionName(t, next)}</strong>, {when}
          </>
        ) : (
          t('digest.next.none')
        )}
      </span>
      <ChevronRight size={14} aria-hidden="true" />
    </button>
  );
}

function ReadTab({ view }: { view: View }) {
  const t = useT();
  // Null follows the newest one, also when another arrives.
  const [picked, setPicked] = useState<number | null>(null);
  const { history, prefs, schedule } = view;
  const at = Math.max(
    0,
    history.findIndex((d) => d.id === picked),
  );
  const entry = history[at];

  if (!entry) {
    const on = prefs.close || prefs.preopen;
    return (
      <>
        {on && <NextLine prefs={prefs} schedule={schedule} />}
        <PanelEmpty
          icon={Newspaper}
          title={t('digest.empty.title')}
          text={t(on ? 'digest.empty.on' : 'digest.empty.off')}
          {...(on
            ? {}
            : { action: { label: t('digest.empty.setUp'), onClick: () => setTab('schedule') } })}
        />
      </>
    );
  }
  const show = (i: number) => setPicked(i <= 0 ? null : (history[i]?.id ?? null));
  return (
    <>
      <NextLine prefs={prefs} schedule={schedule} />
      <article className="dgp-card" aria-label={`${editionName(t, entry.edition)}, ${entry.day}`}>
        <header className="dgp-bar">
          <Deliveries entry={entry} t={t} />
          <button
            type="button"
            className="io-icon-btn"
            aria-label={t('digest.older')}
            title={t('digest.older')}
            disabled={at >= history.length - 1}
            onClick={() => show(at + 1)}
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            className="io-icon-btn"
            aria-label={t('digest.newer')}
            title={t('digest.newer')}
            disabled={at === 0}
            onClick={() => show(at - 1)}
          >
            <ChevronRight size={16} />
          </button>
        </header>
        <div key={entry.id} className="io-enter">
          {entry.content ? (
            <DigestContent
              content={entry.content}
              onSymbol={(s) => commands.execute('chart.setSymbol', s)}
            />
          ) : (
            <pre className="dg-body">{entry.body}</pre>
          )}
        </div>
      </article>
      {history.length > 1 && (
        <section className="dgp-list" aria-label={t('digest.history')}>
          <h3 className="dgp-label">{t('digest.history')}</h3>
          {history.map((d, i) => {
            const Icon = EDITION_ICONS[d.edition];
            return (
              <button
                key={d.id}
                type="button"
                className="dgp-row"
                aria-current={i === at || undefined}
                onClick={(e) => {
                  show(i);
                  e.currentTarget.closest('.nav-body')?.scrollTo({ top: 0 });
                }}
              >
                <span className="dgp-tile">
                  <Icon size={14} aria-hidden="true" />
                </span>
                <span className="dgp-text">
                  <span className="dgp-name">{`${editionName(t, d.edition)} · ${formatDay(d.day)}`}</span>
                  <span className="dgp-sub">{d.content?.headline ?? statusText(t, d)}</span>
                </span>
              </button>
            );
          })}
        </section>
      )}
    </>
  );
}

/** Where the digest went: one chip per channel, and why one failed. */
function Deliveries({ entry, t }: { entry: DigestEntry; t: T }) {
  const failed = entry.deliveries.filter((d) => d.status === 'failed' && d.error);
  return (
    <div className="dgp-sent">
      {entry.deliveries.length === 0 ? (
        <span className="dgp-sub">{statusText(t, entry)}</span>
      ) : (
        entry.deliveries.map((d, i) => (
          <span key={i} className={`al-chip al-chip-${d.status}`}>
            {`${CHANNEL_NAMES[d.channel as keyof typeof CHANNEL_NAMES] ?? d.channel}: ${t(
              d.status === 'sent'
                ? 'digest.delivery.sent'
                : d.status === 'failed'
                  ? 'digest.delivery.failed'
                  : 'digest.delivery.pending',
            )}`}
          </span>
        ))
      )}
      {failed.map((d, i) => (
        <span key={i} className="dgp-fail">
          {d.error}
        </span>
      ))}
    </div>
  );
}

function ScheduleTab({ view: p }: { view: View }) {
  const t = useT();
  const admin = useIsAdmin();
  const now = useNow();
  const { prefs, schedule } = p;
  const noRun = schedule !== null && schedule.closeAfter === null && !schedule.closeRunning;
  const when = (e: DigestEdition): string => {
    if (!prefs[e]) return t('digest.off');
    if (!schedule) return t('digest.on');
    if (e === 'preopen') return t('digest.next.at', { when: whenText(t, schedule.preopenAt, now) });
    const text = closeText(t, schedule, now);
    return text ? t('digest.next.at', { when: text }) : t('digest.noRun');
  };
  const nowhere = !hasDestination(prefs, p.channels);
  return (
    <>
      <section className="dgp-list" aria-label={t('digest.editions')}>
        {(['close', 'preopen'] as const).map((e) => {
          const Icon = EDITION_ICONS[e];
          return (
            <div key={e} className={`dgp-row dgp-edition${prefs[e] ? ' on' : ''}`}>
              <label className="dgp-toggle">
                <span className="dgp-tile">
                  <Icon size={14} aria-hidden="true" />
                </span>
                <span className="dgp-text">
                  <span className="dgp-name">{editionName(t, e)}</span>
                  <span className="dgp-sub">{when(e)}</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className="io-switch"
                  aria-label={editionName(t, e)}
                  checked={prefs[e]}
                  onChange={(ev) => p.onChange({ ...prefs, [e]: ev.target.checked })}
                />
              </label>
              {e === 'preopen' && (
                <Reveal open={prefs.preopen}>
                  <div className="dgp-time">
                    <label htmlFor="dgp-time">{t('digest.sendAt')}</label>
                    <input
                      id="dgp-time"
                      type="time"
                      className="io-input"
                      max="11:59"
                      value={p.timeDraft}
                      aria-invalid={p.timeError ? true : undefined}
                      onChange={(ev) => p.onTimeDraft(ev.target.value)}
                      onBlur={p.onTimeCommit}
                    />
                    {schedule && (
                      <span className="dgp-sub">
                        {t('digest.zone', {
                          city: (schedule.timeZone.split('/').pop() ?? '').replace(/_/g, ' '),
                        })}
                      </span>
                    )}
                  </div>
                  {p.timeError && (
                    <span className="dg-field-error" role="alert">
                      {p.timeError}
                    </span>
                  )}
                </Reveal>
              )}
            </div>
          );
        })}
      </section>
      <Reveal open={noRun && prefs.close}>
        <div className="al-banner" role="status">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>{t('digest.noRun.why')}</span>
        </div>
      </Reveal>
      <section aria-label={t('digest.sendTo')}>
        <h3 className="dgp-label">{t('digest.sendTo')}</h3>
        <ChannelChips
          channels={p.channels}
          selected={(c) => prefs.channels.includes(c)}
          onToggle={(c, on) =>
            p.onChange({ ...prefs, channels: withChannel(prefs.channels, c, on) })
          }
          onManage={admin ? () => openSettings('channels') : undefined}
          label={t('digest.sendTo')}
        />
        <Reveal open={nowhere}>
          <p className="dgp-hint">{t('digest.onlyHere')}</p>
        </Reveal>
      </section>
      <button type="button" className="dgp-next" onClick={() => openSettings('digest')}>
        <Settings2 size={14} aria-hidden="true" />
        <span>{t('digest.moreSettings')}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </button>
    </>
  );
}
