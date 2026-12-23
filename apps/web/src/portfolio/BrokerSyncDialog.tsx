import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createBroker,
  deleteBroker,
  listBrokers,
  updateBroker,
  type BrokerConnection,
  type BrokerCredentials,
} from '../api/brokers';
import { errorMessage } from '../api/client';
import type { Portfolio } from '../api/portfolio';
import { relativeTime } from '../sidebar/format';
import { Modal } from '../ui/Modal';
import { confirmDialog } from '../ui/Prompt';
import { Reveal } from '../ui/Reveal';
import { Skeleton } from '../ui/Skeleton';
import {
  BROKER_NAME,
  buildCreate,
  EMPTY_ADD,
  resultLine,
  runSync,
  withoutSecrets,
  type AddForm,
} from './brokerSync';

const spinner = <Loader2 size={14} className="io-spin" aria-hidden="true" />;

const IBKR_HELP =
  'Create an Activity Flex Query with Trades (Execution level) and Cash Transactions, date format yyyyMMdd;HHmmss, then enable Flex Web Service to get a token.';

function CredentialsForm({
  conn,
  busy,
  saving,
  onSubmit,
}: {
  conn: BrokerConnection;
  busy: boolean;
  saving: boolean;
  /** Resolves true when saved; the typed secrets are dropped otherwise. */
  onSubmit: (c: BrokerCredentials) => Promise<boolean>;
}) {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const alpaca = conn.broker === 'alpaca';
  const ok = alpaca ? !!a.trim() && !!b.trim() : !!a.trim();
  return (
    <div className="pf-import-row pf-bk-creds">
      <input
        className="io-input"
        type={alpaca ? 'text' : 'password'}
        autoComplete="off"
        aria-label={alpaca ? 'Key id' : 'Flex token'}
        placeholder={alpaca ? 'Key id' : 'Flex token'}
        value={a}
        onChange={(e) => setA(e.target.value)}
      />
      {alpaca ? (
        <input
          className="io-input"
          type="password"
          autoComplete="off"
          aria-label="Secret key"
          placeholder="Secret key"
          value={b}
          onChange={(e) => setB(e.target.value)}
        />
      ) : null}
      <button
        type="button"
        className="io-btn io-btn-primary"
        disabled={busy || !ok}
        onClick={() => {
          const cred = alpaca ? { keyId: a.trim(), secretKey: b.trim() } : { token: a.trim() };
          void onSubmit(cred).then((ok) => {
            if (ok) return;
            setB('');
            if (!alpaca) setA('');
          });
        }}
      >
        {saving ? spinner : null}
        Save credentials
      </button>
    </div>
  );
}

export function BrokerSyncDialog({
  portfolio,
  onClose,
}: {
  portfolio: Portfolio;
  onClose: () => void;
}) {
  const pid = portfolio.id;
  const [conns, setConns] = useState<BrokerConnection[] | null>(null);
  /** Server auto-sync interval; 0 = off. Unknown until the list loads. */
  const [autoHours, setAutoHours] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Connection id (or 'add') of the running request. */
  const [busy, setBusy] = useState<string | null>(null);
  /** Which button started it, so only that one shows it is working. */
  const [busyAction, setBusyAction] = useState<'preview' | 'sync' | 'other'>('other');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [lines, setLines] = useState<Record<string, string>>({});
  const [form, setForm] = useState<AddForm>(EMPTY_ADD);
  const [adding, setAdding] = useState(false);
  const [now] = useState(() => Date.now());
  const addCard = useRef<HTMLDivElement>(null);
  // Opening the form can land it below the fold: bring it into view and focus its first input.
  useEffect(() => {
    if (!adding) return;
    const el = addCard.current;
    el?.scrollIntoView({ block: 'nearest' });
    el?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
  }, [adding]);

  const reload = useCallback(async () => {
    try {
      const r = await listBrokers(pid);
      setConns(r.connections);
      setAutoHours(r.autoSyncHours);
      setLoadError(null);
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }, [pid]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch on open; sets state only after the await
    void reload();
  }, [reload]);

  const replace = (c: BrokerConnection) =>
    setConns((list) => (list ?? []).map((x) => (x.id === c.id ? c : x)));
  const fail = (key: string, e: unknown) => setErrors((m) => ({ ...m, [key]: errorMessage(e) }));
  const clear = (key: string) => {
    setErrors((m) => ({ ...m, [key]: '' }));
    setLines((m) => ({ ...m, [key]: '' }));
  };

  /** Run one request with the busy flag and inline error handling. */
  const act = async (
    key: string,
    fn: () => Promise<void>,
    action: typeof busyAction = 'other',
  ): Promise<boolean> => {
    if (busy) return false;
    setBusy(key);
    setBusyAction(action);
    clear(key);
    try {
      await fn();
      return true;
    } catch (e) {
      fail(key, e);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const sync = (c: BrokerConnection, dryRun: boolean) =>
    act(
      c.id,
      async () => {
        try {
          const r = await runSync(pid, c.id, dryRun, () => void reload());
          setLines((m) => ({ ...m, [c.id]: resultLine(r) }));
        } finally {
          // A failed sync records lastError/lastStatus on the connection; show them.
          if (!dryRun) await reload();
        }
      },
      dryRun ? 'preview' : 'sync',
    );

  const remove = async (c: BrokerConnection) => {
    const ok = await confirmDialog({
      title: 'Remove connection',
      message: `Remove "${c.label}"? Imported transactions are kept.`,
      okLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    await act(c.id, async () => {
      await deleteBroker(pid, c.id);
      setConns((list) => (list ?? []).filter((x) => x.id !== c.id));
    });
  };

  const add = async () => {
    const built = buildCreate(form);
    if ('error' in built) {
      fail('add', new Error(built.error));
      return;
    }
    const ok = await act('add', async () => {
      const c = await createBroker(pid, built.body);
      setConns((list) => [...(list ?? []), c]);
      setForm({ ...EMPTY_ADD, broker: form.broker });
      setAdding(false);
    });
    if (!ok) setForm(withoutSecrets);
  };
  const close = () => {
    setForm(withoutSecrets);
    onClose();
  };

  const set = <K extends keyof AddForm>(k: K, v: AddForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <Modal
      title="Broker sync"
      className="pf-dlg"
      onClose={close}
      width={620}
      footer={
        <>
          <div className="io-spacer" />
          <button type="button" className="io-btn io-btn-primary" onClick={close}>
            Done
          </button>
        </>
      }
    >
      <div className="pf-import-steps">
        <p className="pf-muted">
          Pull trades and cash movements from your broker with read-only access. Rows already
          imported are skipped.
        </p>
        {loadError ? (
          <p className="pf-dlg-err" role="alert">
            {loadError}
          </p>
        ) : null}
        {conns === null && !loadError ? <Skeleton /> : null}

        {(conns ?? []).map((c) => {
          const working = busy === c.id;
          return (
            <div
              key={c.id}
              className="pf-bk-card io-enter"
              role="group"
              aria-label={c.label}
              data-testid="broker-conn"
            >
              <div className="pf-bk-head">
                <strong>{c.label}</strong>
                <span className="pf-muted">
                  {BROKER_NAME[c.broker]}
                  {c.broker === 'alpaca' && c.config.paper ? ' (paper)' : ''}
                  {c.secretHint ? ` ••••${c.secretHint}` : ''}
                </span>
              </div>
              <p className="pf-muted">
                {c.lastSyncAt
                  ? `Last sync ${relativeTime(Date.parse(c.lastSyncAt) / 1000, now)}${
                      c.lastStatus ? ` (${c.lastStatus})` : ''
                    }`
                  : 'Never synced'}
              </p>
              {c.lastResult ? <p className="pf-muted">{resultLine(c.lastResult)}</p> : null}
              {c.lastError && !(c.needsCredentials && /re-enter credentials/i.test(c.lastError)) ? (
                <p className="pf-dlg-err" role="alert">
                  {c.lastError}
                </p>
              ) : null}
              {c.needsCredentials ? (
                <>
                  <p className="pf-warn" role="status">
                    Re-enter credentials to keep syncing.
                  </p>
                  <CredentialsForm
                    conn={c}
                    busy={busy !== null}
                    saving={working && busyAction === 'other'}
                    onSubmit={(cred) =>
                      act(c.id, async () =>
                        replace(await updateBroker(pid, c.id, { credentials: cred })),
                      )
                    }
                  />
                </>
              ) : null}
              <div className="pf-import-row">
                <label className="pf-bk-check">
                  <input
                    type="checkbox"
                    checked={c.autoSync}
                    disabled={busy !== null || autoHours === 0}
                    onChange={(e) =>
                      void act(c.id, async () =>
                        replace(await updateBroker(pid, c.id, { autoSync: e.target.checked })),
                      )
                    }
                  />
                  Auto-sync
                </label>
                {autoHours !== null ? (
                  <span className="pf-muted">
                    {autoHours === 0 ? 'Auto sync is off on this server' : `every ${autoHours} h`}
                  </span>
                ) : null}
                <div className="io-spacer" />
                <button
                  type="button"
                  className="io-btn"
                  disabled={busy !== null || c.needsCredentials}
                  onClick={() => void sync(c, true)}
                >
                  {working && busyAction === 'preview' ? spinner : null}
                  Preview
                </button>
                <button
                  type="button"
                  className="io-btn io-btn-primary"
                  disabled={busy !== null || c.needsCredentials}
                  onClick={() => void sync(c, false)}
                >
                  {working && busyAction === 'sync' ? (
                    <>
                      {spinner}
                      Working…
                    </>
                  ) : (
                    'Sync now'
                  )}
                </button>
                <button
                  type="button"
                  className="io-btn"
                  disabled={busy !== null}
                  onClick={() => void remove(c)}
                >
                  Remove
                </button>
              </div>
              <Reveal open={!!lines[c.id]}>
                <p role="status">{lines[c.id]}</p>
              </Reveal>
              <Reveal open={!!errors[c.id] && errors[c.id] !== c.lastError}>
                <p className="pf-dlg-err" role="alert">
                  {errors[c.id]}
                </p>
              </Reveal>
            </div>
          );
        })}

        {conns && conns.length === 0 ? <p className="pf-muted">No connections yet.</p> : null}

        {adding ? (
          <div className="pf-bk-card io-enter" ref={addCard}>
            <div className="wl-seg pf-kinds" role="radiogroup" aria-label="Broker">
              {(['alpaca', 'ibkr'] as const).map((b) => (
                <button
                  key={b}
                  type="button"
                  role="radio"
                  aria-checked={form.broker === b}
                  aria-pressed={form.broker === b}
                  onClick={() => set('broker', b)}
                >
                  {BROKER_NAME[b]}
                </button>
              ))}
            </div>
            <label className="pf-field">
              <span>Label (optional)</span>
              <input
                className="io-input"
                value={form.label}
                placeholder={BROKER_NAME[form.broker]}
                onChange={(e) => set('label', e.target.value)}
              />
            </label>
            {form.broker === 'alpaca' ? (
              <>
                <label className="pf-field">
                  <span>Key id</span>
                  <input
                    className="io-input"
                    autoComplete="off"
                    value={form.keyId}
                    onChange={(e) => set('keyId', e.target.value)}
                  />
                </label>
                <label className="pf-field">
                  <span>Secret key</span>
                  <input
                    className="io-input"
                    type="password"
                    autoComplete="off"
                    value={form.secretKey}
                    onChange={(e) => set('secretKey', e.target.value)}
                  />
                </label>
                <label className="pf-bk-check">
                  <input
                    type="checkbox"
                    checked={form.paper}
                    onChange={(e) => set('paper', e.target.checked)}
                  />
                  Paper trading account
                </label>
                <p className="pf-muted">
                  Alpaca keys can also trade; TickerGlass only calls read-only endpoints.
                </p>
              </>
            ) : (
              <>
                <label className="pf-field">
                  <span>Flex token</span>
                  <input
                    className="io-input"
                    type="password"
                    autoComplete="off"
                    value={form.token}
                    onChange={(e) => set('token', e.target.value)}
                  />
                </label>
                <label className="pf-field">
                  <span>Query id</span>
                  <input
                    className="io-input"
                    inputMode="numeric"
                    value={form.queryId}
                    onChange={(e) => set('queryId', e.target.value)}
                  />
                </label>
                <p className="pf-muted">{IBKR_HELP}</p>
              </>
            )}
            <Reveal open={!!errors.add}>
              <p className="pf-dlg-err" role="alert">
                {errors.add}
              </p>
            </Reveal>
            <div className="pf-import-row">
              <div className="io-spacer" />
              <button
                type="button"
                className="io-btn"
                disabled={busy !== null}
                onClick={() => {
                  clear('add');
                  setForm(withoutSecrets);
                  setAdding(false);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="io-btn io-btn-primary"
                disabled={busy !== null}
                onClick={() => void add()}
              >
                {busy === 'add' ? (
                  <>
                    {spinner}
                    Connecting…
                  </>
                ) : (
                  'Connect'
                )}
              </button>
            </div>
          </div>
        ) : (
          <div className="pf-import-row pf-bk-add">
            <button type="button" className="io-btn" onClick={() => setAdding(true)}>
              Add connection
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
