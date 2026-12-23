import { useEffect, useId, useRef, useState } from 'react';
import type { AlertChannels } from '../api/alerts';
import { getAlertChannels } from '../api/alerts';
import { errorMessage } from '../api/client';
import {
  getDigestHistory,
  getDigestPrefs,
  getDigestSchedule,
  getDigestSend,
  previewDigest,
  putDigestPrefs,
  sendDigestNow,
  type DigestEdition,
  type DigestEntry,
  type DigestPrefs,
  type DigestPreview,
  type DigestSchedule,
} from '../api/digest';
import { listWatchlists } from '../api/persistence';
import { useT } from '../i18n';
import { confirmDialog } from '../ui/Prompt';
import { toast } from '../ui/Toast';
import type { DigestViewProps } from './DigestTab';
import { serial, validPreopenTime } from './model';
import { digestChanged, useDigestChanges } from './store';

export interface DigestState {
  /** Null until the preferences are loaded. */
  view:
    | (Omit<DigestViewProps, 'onManageChannels'> & {
        historyLoaded: boolean;
        schedule: DigestSchedule | null;
      })
    | null;
  loadError: string | null;
  retry: () => void;
}

/** How often and how many times the history is read again while a delivery is pending. */
const POLL_MS = 3000;
const MAX_POLLS = 20;

/** The digest's preferences, history, preview and sending (docs/digest.md), for Settings → Digest
 * and the Digest panel. Changes are saved as they are made, one at a time; when both are open,
 * a change in one shows in the other. */
export function useDigest(): DigestState {
  const t = useT();
  const [prefs, setPrefs] = useState<DigestPrefs | null>(null);
  const [channels, setChannels] = useState<AlertChannels | null>(null);
  const [lists, setLists] = useState<{ id: string; name: string }[]>([]);
  const [history, setHistory] = useState<DigestEntry[]>([]);
  const [preview, setPreview] = useState<DigestPreview | null>(null);
  const [edition, setEdition] = useState<DigestEdition>('close');
  const [busy, setBusy] = useState<'preview' | 'send' | null>(null);
  const [writing, setWriting] = useState(false);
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

  const [schedule, setSchedule] = useState<DigestSchedule | null>(null);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const me = useId();
  const changes = useDigestChanges();
  const [seenSeq] = useState(changes.seq);

  const adopt = (next: DigestPrefs) => {
    setPrefs(next);
    setTimeDraft(next.preopenTime);
    setWebhookDraft(next.webhookUrl ?? '');
  };
  // After a save of `sent`: a field edited while the request ran keeps what was typed.
  const syncTime = (sent: DigestPrefs, server: DigestPrefs) =>
    setTimeDraft((draft) => (draft === sent.preopenTime ? server.preopenTime : draft));
  const syncWebhook = (sent: DigestPrefs, server: DigestPrefs) =>
    setWebhookDraft((draft) =>
      (draft.trim() || null) === sent.webhookUrl ? (server.webhookUrl ?? '') : draft,
    );

  useEffect(() => {
    const ac = new AbortController();
    const o = { signal: ac.signal };
    const fail = (err: unknown) => {
      if (!ac.signal.aborted) setLoadError(errorMessage(err));
    };
    getDigestPrefs(o).then(adopt, fail);
    getAlertChannels(o).then(setChannels, fail);
    listWatchlists(o).then((rows) => setLists(rows.map((w) => ({ id: w.id, name: w.name }))), fail);
    getDigestHistory(20, o).then((rows) => {
      setHistory(rows);
      setHistoryLoaded(true);
    }, fail);
    // Reopened while the server still waits for the summary: pick it up again.
    getDigestSend(o).then(
      (s) => setWriting(s?.status === 'writing'),
      () => undefined,
    );
    return () => ac.abort();
  }, [reloads]);

  // Only informs: without it the panel just leaves the times out.
  const at = prefs?.preopenTime;
  useEffect(() => {
    if (at === undefined) return;
    const ac = new AbortController();
    getDigestSchedule({ signal: ac.signal }).then(setSchedule, () => undefined);
    return () => ac.abort();
  }, [at, reloads, changes.seq]);

  // The other place this hook is used in saved or sent something, or a new digest arrived.
  useEffect(() => {
    if (changes.seq === seenSeq || changes.by === me) return;
    const ac = new AbortController();
    const o = { signal: ac.signal };
    getDigestHistory(20, o).then(setHistory, () => undefined);
    if (changes.by === null) return () => ac.abort(); // only a new digest
    getDigestPrefs(o).then(adopt, () => undefined);
    getDigestSend(o).then(
      (s) => setWriting(s?.status === 'writing'),
      () => undefined,
    );
    return () => ac.abort();
  }, [changes, me, seenSeq]);

  // Deliveries finish in the background: read the history again until none is pending.
  const polls = useRef(0);
  const [pollTick, setPollTick] = useState(0);
  const pending = history.some((d) => d.deliveries.some((x) => x.status === 'pending'));
  useEffect(() => {
    if (!pending || polls.current >= MAX_POLLS) return;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      polls.current += 1;
      getDigestHistory(20, { signal: ac.signal })
        .then(setHistory, () => undefined)
        .finally(() => {
          if (!ac.signal.aborted) setPollTick((n) => n + 1);
        });
    }, POLL_MS);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [pending, pollTick]);

  // Follow a send that waits for the AI summary; the server bounds how long that takes.
  useEffect(() => {
    if (!writing) return;
    const ac = new AbortController();
    const o = { signal: ac.signal };
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const send = await getDigestSend(o);
        if (send?.status !== 'writing') {
          if (send?.status !== 'sent') setError(t('digest.sendFailed'));
          else if (send.summary) toast(t('digest.sent'), 'success');
          else toast(t('digest.sentNoSummary'), 'error');
          const rows = await getDigestHistory(20, o).catch(() => null);
          if (ac.signal.aborted) return;
          if (rows) setHistory(rows);
          polls.current = 0;
          setPollTick((n) => n + 1);
          setWriting(false);
          return;
        }
      } catch {
        // Offline or restarting: ask again.
      }
      if (!ac.signal.aborted) timer = setTimeout(() => void check(), POLL_MS);
    };
    timer = setTimeout(() => void check(), POLL_MS);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [writing, t]);

  const retry = () => {
    setLoadError(null);
    setReloads((n) => n + 1);
  };
  if (!prefs) return { view: null, loadError, retry };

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
          if (mine !== latest.current) return;
          setPrefs(saved);
          digestChanged(me);
          syncTime(next, saved);
          syncWebhook(next, saved);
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
            if (field !== 'time') syncTime(next, server);
            if (field !== 'webhook') syncWebhook(next, server);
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
        const sent = await sendDigestNow(edition);
        if (sent.status === 'writing') {
          setWriting(true);
          digestChanged(me);
          return;
        }
        toast(t('digest.sent'), 'success');
        polls.current = 0;
        setPollTick((n) => n + 1);
        setHistory(await getDigestHistory(20));
        digestChanged(me);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return {
    loadError,
    retry,
    view: {
      t,
      prefs,
      timeDraft,
      webhookDraft,
      timeError,
      webhookError,
      saving: saving > 0,
      channels,
      lists,
      history,
      historyLoaded,
      schedule,
      preview,
      edition,
      busy,
      writing,
      error,
      onEdition: (e) => {
        setEdition(e);
        setPreview(null);
      },
      onChange: change,
      onTimeDraft: setTimeDraft,
      onTimeCommit: commitTime,
      onWebhookDraft: setWebhookDraft,
      onWebhookCommit: commitWebhook,
      onPreview: () => void run('preview'),
      onSend: () => void run('send'),
    },
  };
}
