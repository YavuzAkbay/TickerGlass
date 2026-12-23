import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../api/client';
import {
  getSecConfig,
  putSecConfig,
  startHoldersIngest,
  startInsiderSweep,
  type SecConfig,
} from '../api/insiders';
import { useT } from '../i18n';
import { invalidateHolders, invalidateInsiders } from '../symbolInfo/api';
import { ErrorBox } from '../ui/ErrorBox';
import { Reveal } from '../ui/Reveal';
import { toast } from '../ui/Toast';
import { SecHoldersView, applyIngestAnswer } from './SecHolders';
import { SecInsiderSweepView, applySweepAnswer } from './SecInsiderSweep';
import { Group } from './serverUi';

/** Poll interval of the 13F ingest status while it runs. */
export const HOLDERS_POLL_MS = 5000;

/** Poll interval and watch window after enabling the insider sweep. */
export const INSIDERS_POLL_MS = 3000;
const INSIDERS_WATCH_MS = 15_000;

/** Settings → Server → SEC EDGAR (admin): the User-Agent SEC requires of automated clients. */
export function SecSection() {
  const t = useT();
  const [cfg, setCfg] = useState<SecConfig | null>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** Counts the Retry clicks after a failed load. */
  const [attempt, setAttempt] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [holdersBusy, setHoldersBusy] = useState(false);
  const [insidersBusy, setInsidersBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    getSecConfig().then(
      (c) => {
        if (!alive) return;
        setCfg(c);
        setValue(c.userAgent ?? '');
        setError(null);
      },
      (err) => alive && setError(errorMessage(err)),
    );
    return () => {
      alive = false;
    };
  }, [attempt]);

  const running = cfg?.holders?.running === true;
  useEffect(() => {
    if (!running) return;
    let alive = true;
    const id = setInterval(() => {
      getSecConfig().then(
        (c) => {
          if (!alive) return;
          setCfg(c);
          if (!c.holders?.running) {
            invalidateHolders();
            if (!c.holders?.error) toast(t('srv.secHoldersDone'), 'success');
          }
        },
        // A failed poll is retried on the next tick.
        () => undefined,
      );
    }, HOLDERS_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [running, t]);

  const sweeping = cfg?.screenerInsiders?.running === true;
  // The sweep job wakes asynchronously after enabling: watch the status for a short window.
  const [watching, setWatching] = useState(false);
  const wasRunning = useRef(false);
  useEffect(() => {
    if (!watching) return;
    const id = setTimeout(() => setWatching(false), INSIDERS_WATCH_MS);
    return () => clearTimeout(id);
  }, [watching]);
  useEffect(() => {
    if (!sweeping && !watching) return;
    let alive = true;
    const id = setInterval(() => {
      getSecConfig().then(
        (c) => {
          if (!alive) return;
          setCfg(c);
          const run = c.screenerInsiders?.running === true;
          if (run) wasRunning.current = true;
          else if (wasRunning.current) {
            wasRunning.current = false;
            setWatching(false);
            if (!c.screenerInsiders?.error) toast(t('srv.secInsidersDone'), 'success');
          }
        },
        // A failed poll is retried on the next tick.
        () => undefined,
      );
    }, INSIDERS_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [sweeping, watching, t]);

  const toggleInsiders = (enabled: boolean) => {
    setInsidersBusy(true);
    setSaveError(null);
    putSecConfig({ screenerInsiders: enabled })
      .then((c) => {
        setCfg(c);
        setWatching(enabled && c.screenerInsiders?.running !== true);
        toast(t(enabled ? 'srv.secInsidersEnabled' : 'srv.secInsidersDisabled'), 'success');
      })
      .catch((err) => setSaveError(errorMessage(err)))
      .finally(() => setInsidersBusy(false));
  };

  const sweepInsiders = () => {
    setInsidersBusy(true);
    setSaveError(null);
    startInsiderSweep()
      // 409: disabled, not configured or already running; the status shows the rest.
      .then((r) =>
        getSecConfig().then((c) => {
          const next = applySweepAnswer(c, r.started);
          setCfg(next.cfg);
          toast(t(next.message), r.started ? 'success' : 'info');
        }),
      )
      .catch((err) => setSaveError(errorMessage(err)))
      .finally(() => setInsidersBusy(false));
  };

  const toggleHolders = (enabled: boolean) => {
    setHoldersBusy(true);
    setSaveError(null);
    putSecConfig({ holders: enabled })
      .then((c) => {
        setCfg(c);
        invalidateHolders();
        toast(t(enabled ? 'srv.secHoldersEnabled' : 'srv.secHoldersDisabled'), 'success');
      })
      .catch((err) => setSaveError(errorMessage(err)))
      .finally(() => setHoldersBusy(false));
  };

  /** Re-read the status; the server decides whether an ingest is running. */
  const handleIngestStarted = (started: boolean) =>
    getSecConfig().then((c) => {
      const next = applyIngestAnswer(c, started);
      setCfg(next.cfg);
      invalidateHolders();
      toast(t(next.message), started ? 'success' : 'info');
    });

  const ingestHolders = () => {
    setHoldersBusy(true);
    setSaveError(null);
    startHoldersIngest()
      // 409: disabled, not configured or already running; the status shows the rest.
      .then((r) => handleIngestStarted(r.started))
      .catch((err) => setSaveError(errorMessage(err)))
      .finally(() => setHoldersBusy(false));
  };

  const save = (next: string | null) => {
    setSaving(true);
    setSaveError(null);
    putSecConfig(next)
      .then((c) => {
        setCfg(c);
        setValue(c.userAgent ?? '');
        invalidateInsiders();
        toast(t(next === null ? 'srv.secCleared' : 'srv.secSaved'), 'success');
      })
      // 422 (invalid) and 409 (locked by the environment): the server's reason, inline.
      .catch((err) => setSaveError(errorMessage(err)))
      .finally(() => setSaving(false));
  };

  const fromEnv = cfg?.locked === true;
  const dirty = value.trim() !== (cfg?.userAgent ?? '');
  return (
    <>
      {error ? <ErrorBox message={error} retry={() => setAttempt((n) => n + 1)} /> : null}
      <Group>
        <div className="srv-field">
          <label htmlFor="sec-user-agent">{t('srv.secUserAgent')}</label>
          <div className="srv-field-line">
            <input
              id="sec-user-agent"
              className="io-input"
              spellCheck={false}
              autoComplete="off"
              placeholder="Acme Research ops@acme.example"
              maxLength={200}
              value={value}
              readOnly={fromEnv}
              disabled={!cfg}
              onChange={(e) => setValue(e.target.value)}
            />
            {fromEnv ? null : (
              <>
                <button
                  type="button"
                  className={`io-btn${dirty ? ' io-btn-primary' : ''}`}
                  disabled={!cfg || saving || !dirty}
                  onClick={() => save(value.trim() || null)}
                >
                  {t('srv.secSave')}
                </button>
                <button
                  type="button"
                  className="io-btn"
                  disabled={!cfg || saving || !cfg.userAgent}
                  onClick={() => save(null)}
                >
                  {t('srv.secClear')}
                </button>
              </>
            )}
          </div>
          <p className="srv-hint">{t('srv.secHint')}</p>
          {fromEnv ? (
            <p className="srv-hint" data-testid="sec-env-note">
              {t('srv.secFromEnv')}
            </p>
          ) : null}
        </div>
        <Reveal open={saveError !== null}>
          <p className="srv-pad srv-hint srv-warn" role="alert" data-testid="sec-error">
            {saveError}
          </p>
        </Reveal>
      </Group>
      <SecHoldersView
        t={t}
        cfg={cfg}
        busy={holdersBusy}
        onToggle={toggleHolders}
        onIngest={ingestHolders}
      />
      <SecInsiderSweepView
        t={t}
        cfg={cfg}
        busy={insidersBusy}
        onToggle={toggleInsiders}
        onSweep={sweepInsiders}
      />
    </>
  );
}
