/**
 * Settings → Data source → Level 2: the crypto exchanges, the stock sources a user can connect,
 * and how much of the trade history is saved. Secrets are written, never read back.
 */
import { ChevronDown, Eye, EyeOff, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { errorMessage } from '../api/client';
import type { ConfigField } from '../api/provider';
import { useIsAdmin } from '../auth/access';
import { useT, type MessageKey } from '../i18n';
import { formatBytes } from '../settings/serverFormat';
import { ActionRow, Group, Meter, Switch } from '../settings/serverUi';
import { ErrorBox } from '../ui/ErrorBox';
import { confirmDialog } from '../ui/Prompt';
import { Skeleton } from '../ui/Skeleton';
import { toast } from '../ui/Toast';
import {
  deleteFlowHistory,
  fetchFlowSettings,
  fetchFlowSources,
  loginSource,
  removeSourceConfig,
  saveFlowSettings,
  saveSourceConfig,
  setActiveSource,
  testSource,
  type FlowSettings,
  type FlowSettingsPatch,
  type FlowSource,
  type FlowSources,
  type FlowTestResult,
} from './api';
import { getFlowStream } from './stream';
import { STATE_ICONS, STATE_KEYS } from './VenueMenu';
import '../setup/setup.css';
import './orderflow.css';

/** How often the exchange states are read again while the tab is open. */
export const POLL_MS = 4000;
export const MAX_RECORD = 5;
const MB = 1024 * 1024;
const PRESET_MB = [250, 500, 1024, 5120];
const KEEP_DAYS = [7, 30, 90];
const PAIR = /^[A-Z0-9]{1,15}-[A-Z]{3,5}$/;
const DAY_MS = 86_400_000;

const fmtDate = (seconds: number): string =>
  new Date(seconds * 1000).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

// ---------------------------------------------------------------------------
// Crypto

export function CryptoView({
  venues,
  admin,
  busy,
  onToggle,
}: {
  venues: FlowSettings['venues'];
  admin: boolean;
  busy: boolean;
  onToggle: (id: string, on: boolean) => void;
}) {
  const t = useT();
  return (
    <Group title={t('of.set.crypto')} testId="of-set-crypto">
      <p className="srv-pad srv-hint">
        {t('of.set.cryptoNote')}
        {admin ? '' : ` ${t('of.set.adminOnly')}`}
      </p>
      <ul className="srv-list">
        {venues.map((v) => {
          const state = v.enabled ? v.state : 'off';
          const Icon = state ? STATE_ICONS[state] : null;
          return (
            <li key={v.id} className="srv-item of-set-item" data-testid={`of-set-venue-${v.id}`}>
              <div className="srv-lead-text">
                <span>{v.name}</span>
                <span className="srv-hint of-set-state" data-state={state ?? 'idle'}>
                  {Icon ? <Icon size={12} aria-hidden="true" /> : null}
                  {t(state ? STATE_KEYS[state] : 'of.set.idle')}
                </span>
              </div>
              <Switch
                label={t('of.set.use', { name: v.name })}
                checked={v.enabled}
                disabled={!admin || busy}
                onChange={(on) => onToggle(v.id, on)}
              />
            </li>
          );
        })}
      </ul>
    </Group>
  );
}

// ---------------------------------------------------------------------------
// Stock sources

function loginState(s: FlowSource, now = Date.now()) {
  if (!s.login) return null;
  const { state, expiresAt } = s.login;
  // Warned a day ahead, whatever the server calls it.
  if (state === 'ok' && expiresAt !== null && expiresAt * 1000 - now < DAY_MS) return 'expiring';
  return state;
}

/** The one line under a source's name. */
export function sourceSummary(s: FlowSource): MessageKey {
  if (!s.configured) return 'of.set.notConnected';
  const login = loginState(s);
  if (login === 'needed') return 'of.set.loginNeeded';
  if (login === 'expired') return 'of.set.loginExpired';
  if (login === 'expiring') return 'of.set.loginExpiring';
  return s.active ? 'of.set.inUse' : 'of.set.connected';
}

/** "Name (what it does to you)" from the server: a checkbox label and the warning under it. */
export function checkText(label: string): { title: string; hint: string | null } {
  const m = /^(.*?) \((.+)\)$/.exec(label);
  if (!m) return { title: label, hint: null };
  const hint = m[2]!;
  return { title: m[1]!, hint: `${hint[0]!.toUpperCase()}${hint.slice(1)}.` };
}

function Field({
  field,
  value,
  onChange,
}: {
  field: ConfigField;
  /** What the user typed; undefined while untouched. */
  value: string | undefined;
  onChange: (v: string) => void;
}) {
  const t = useT();
  const id = useId();
  const [shown, setShown] = useState(false);
  if (field.source === 'env')
    return (
      <div className="ds-key-field">
        <span>{field.label}</span>
        <span>{t('of.set.env')}</span>
      </div>
    );
  const current = field.secret ? '' : String(field.value ?? '');
  if (typeof field.value === 'boolean') {
    const { title, hint } = checkText(field.label);
    return (
      <div className="of-check">
        <label className="dlg-check">
          <input
            type="checkbox"
            checked={(value ?? current) === 'true'}
            aria-describedby={hint ? id : undefined}
            onChange={(e) => onChange(String(e.target.checked))}
          />
          <span>{title}</span>
        </label>
        {hint ? (
          <span id={id} className="srv-hint">
            {hint}
          </span>
        ) : null}
      </div>
    );
  }
  return (
    <div className="ds-key-field">
      <label htmlFor={id}>{field.label}</label>
      <div className="ds-key-input">
        <input
          id={id}
          className="io-input"
          type={field.secret && !shown ? 'password' : 'text'}
          autoComplete="off"
          spellCheck={false}
          placeholder={field.secret && field.set ? t('of.set.saved') : ''}
          value={value ?? current}
          onChange={(e) => onChange(e.target.value)}
        />
        {field.secret ? (
          <button
            type="button"
            className="io-icon-btn"
            aria-label={t(shown ? 'of.set.hide' : 'of.set.show', {
              field: field.label.toLowerCase(),
            })}
            onClick={() => setShown((v) => !v)}
          >
            {shown ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** A source that needs no key is connected with what the form shows. */
export function connectValues(s: FlowSource): Record<string, string> {
  if (s.configured || s.fields.some((f) => f.required)) return {};
  return Object.fromEntries(
    s.fields
      .filter((f) => !f.secret && f.value !== null && f.value !== '')
      .map((f) => [f.name, String(f.value)]),
  );
}

/** What a save sends: only what was typed; an emptied plain field is cleared. */
export function configValues(
  fields: readonly ConfigField[],
  draft: Record<string, string>,
): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const f of fields) {
    const typed = draft[f.name]?.trim();
    if (typed === undefined || f.source === 'env') continue;
    if (typed) out[f.name] = typed;
    else if (!f.secret && f.set) out[f.name] = null;
  }
  return out;
}

export function SourceDetail({
  source: s,
  onChanged,
}: {
  source: FlowSource;
  onChanged: () => Promise<unknown>;
}) {
  const t = useT();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [redirect, setRedirect] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [result, setResult] = useState<FlowTestResult | null>(null);
  const redirectId = useId();
  const values = { ...connectValues(s), ...configValues(s.fields, draft) };
  const login = loginState(s);

  const run = async (work: () => Promise<unknown>, after?: () => void) => {
    setBusy((b) => b ?? 'save');
    setError(null);
    setResult(null);
    try {
      await work();
      after?.();
    } catch (err) {
      setError(errorMessage(err));
    }
    // Also after a failure: a login link works once, so the next one has to be read.
    await onChanged();
    setBusy(null);
  };

  const test = async () => {
    setBusy('test');
    setError(null);
    setResult(null);
    try {
      setResult(await testSource(s.id));
    } catch (err) {
      setError(errorMessage(err));
    }
    // A test can end a login or clear what had stopped the stream.
    await onChanged();
    setBusy(null);
  };

  const disconnect = async () => {
    const ok = await confirmDialog({
      title: t('of.set.disconnectTitle', { name: s.name }),
      message: t('of.set.disconnectText'),
      okLabel: t('of.set.disconnect'),
      danger: true,
    });
    if (ok)
      await run(
        () => removeSourceConfig(s.id),
        () => setDraft({}),
      );
  };

  const share = async (on: boolean) => {
    if (on) {
      const ok = await confirmDialog({
        title: t('of.set.shareTitle', { name: s.name }),
        message: [t('of.set.shareHint'), s.terms].filter(Boolean).join(' '),
        okLabel: t('of.set.share.ok'),
      });
      if (!ok) return;
    }
    await run(() => saveSourceConfig(s.id, {}, on));
  };

  const steps = [1, 2, 3].map((n) => `of.set.step.${s.id}.${n}` as MessageKey);

  return (
    <div className="of-source-body">
      <p className="srv-hint">
        {s.description} {t(s.capabilities.trades ? 'of.set.full' : 'of.set.depthOnly')}
      </p>
      <div>
        <h4>{t('of.set.steps')}</h4>
        <ol className="srv-hint">
          {steps.map((key) => (
            <li key={key}>{t(key)}</li>
          ))}
        </ol>
      </div>
      <form
        className="ds-key-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(
            () => saveSourceConfig(s.id, values),
            () => setDraft({}),
          );
        }}
      >
        {s.fields.map((f) => (
          <Field
            key={f.name}
            field={f}
            value={draft[f.name]}
            onChange={(v) => setDraft((d) => ({ ...d, [f.name]: v }))}
          />
        ))}
        <div className="of-actions">
          <button
            type="submit"
            className="io-btn io-btn-primary"
            disabled={busy !== null || !Object.keys(values).length}
          >
            {t('of.set.save')}
          </button>
          <button
            type="button"
            className="io-btn"
            disabled={busy !== null || !s.configured}
            onClick={() => void test()}
          >
            {t(busy === 'test' ? 'of.set.testing' : 'of.set.test')}
          </button>
          {s.configured ? (
            <>
              <button
                type="button"
                className="io-btn"
                disabled={busy !== null}
                onClick={() => void run(() => setActiveSource(s.active ? null : s.id))}
              >
                {t(s.active ? 'of.set.stopActive' : 'of.set.makeActive')}
              </button>
              <button
                type="button"
                className="io-btn io-btn-danger-quiet"
                disabled={busy !== null}
                onClick={() => void disconnect()}
              >
                {t('of.set.disconnect')}
              </button>
            </>
          ) : null}
        </div>
      </form>
      {result ? (
        <p className={result.ok ? 'srv-hint' : 'ds-key-error'} role="status">
          {!result.ok
            ? t('of.set.testFail', { error: result.error ?? result.code ?? result.symbol })
            : result.code === 'market_closed'
              ? t('of.set.testClosed')
              : t('of.set.testOk', { symbol: result.symbol })}
        </p>
      ) : null}
      {error ? (
        <p className="ds-key-error" role="alert">
          {error}
        </p>
      ) : null}
      {s.login ? (
        <div className="of-login" data-testid={`of-login-${s.id}`}>
          <h4>{t('of.set.login')}</h4>
          {login === 'ok' || login === 'expiring' || login === 'expired' ? (
            <p className={login === 'ok' ? 'srv-hint' : 'srv-hint srv-warn'}>
              {login === 'expired'
                ? t('of.set.expired')
                : s.login.expiresAt === null
                  ? t('of.set.loginOkOpen')
                  : t(login === 'ok' ? 'of.set.loginOk' : 'of.set.expiring', {
                      date: fmtDate(s.login.expiresAt),
                    })}
            </p>
          ) : null}
          {s.login.url === null ? (
            <p className="srv-hint">
              {t(s.configured ? 'of.set.loginOwner' : 'of.set.loginSaveFirst')}
            </p>
          ) : (
            <form
              className="ds-key-form"
              onSubmit={(e) => {
                e.preventDefault();
                void run(
                  () => loginSource(s.id, redirect.trim()),
                  () => setRedirect(''),
                );
              }}
            >
              <div className="of-actions">
                <a className="io-btn" href={s.login.url} target="_blank" rel="noreferrer noopener">
                  {t(login === 'needed' ? 'of.set.loginOpen' : 'of.set.loginAgain')}
                </a>
              </div>
              <p className="srv-hint">{t('of.set.loginNote')}</p>
              <div className="ds-key-field">
                <label htmlFor={redirectId}>{t('of.set.loginPaste')}</label>
                <input
                  id={redirectId}
                  className="io-input"
                  autoComplete="off"
                  spellCheck={false}
                  value={redirect}
                  onChange={(e) => setRedirect(e.target.value)}
                />
              </div>
              <div className="of-actions">
                <button
                  type="submit"
                  className="io-btn"
                  disabled={busy !== null || !redirect.trim()}
                >
                  {t('of.set.loginFinish')}
                </button>
              </div>
            </form>
          )}
        </div>
      ) : null}
      {s.configured ? (
        <div className="of-share">
          <div className="srv-lead-text">
            <span>{t('of.set.share')}</span>
            <span className="srv-hint">{t('of.set.shareHint')}</span>
            {s.terms ? <span className="srv-hint">{s.terms}</span> : null}
          </div>
          <Switch
            label={t('of.set.share')}
            checked={s.shared}
            disabled={busy !== null}
            onChange={(on) => void share(on)}
          />
        </div>
      ) : null}
    </div>
  );
}

export function StocksView({
  data,
  initialOpen,
  onChanged,
}: {
  data: FlowSources;
  initialOpen?: string | null;
  onChanged: () => Promise<unknown>;
}) {
  const t = useT();
  const [open, setOpen] = useState<string | null>(initialOpen ?? null);
  return (
    <ul className="srv-list">
      {data.sources.map((s) => {
        const expanded = open === s.id;
        const login = loginState(s);
        const warn = s.configured && (login === 'expired' || login === 'expiring');
        return (
          <li key={s.id} className="of-source" data-testid={`of-source-${s.id}`}>
            <button
              type="button"
              className="of-source-head"
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? null : s.id)}
            >
              <span className="srv-lead-text">
                <span>{s.name}</span>
                <span className={`srv-hint${warn ? ' srv-warn' : ''}`}>
                  {t(sourceSummary(s))}
                  {s.tested ? '' : ` · ${t('of.set.untested')}`}
                </span>
              </span>
              <ChevronDown size={16} aria-hidden="true" />
            </button>
            {expanded ? <SourceDetail source={s} onChanged={onChanged} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Saved trades

/** The preset a saved limit stands for (binary or decimal megabytes), or 'custom'. */
export function limitChoice(maxBytes: number): string {
  if (maxBytes === 0) return '0';
  const mb = PRESET_MB.find(
    (p) => maxBytes === p * MB || maxBytes === (p >= 1024 ? p / 1024 : p / 1000) * 1e9,
  );
  return mb === undefined ? 'custom' : String(mb);
}

export function StorageView({
  storage: s,
  admin,
  busy,
  onSave,
  onDelete,
}: {
  storage: FlowSettings['storage'];
  admin: boolean;
  busy: boolean;
  onSave: (patch: FlowSettingsPatch) => void;
  onDelete: () => void;
}) {
  const t = useT();
  const [custom, setCustom] = useState<string | null>(null);
  const [coin, setCoin] = useState('');
  const [bad, setBad] = useState(false);
  const off = !admin || busy;
  const choice = custom === null ? limitChoice(s.maxBytes) : 'custom';
  const customMb = custom ?? String(Math.round(s.maxBytes / MB));
  const full = s.record.length >= MAX_RECORD;

  const add = () => {
    const symbol = coin.trim().toUpperCase();
    if (!PAIR.test(symbol)) {
      setBad(true);
      return;
    }
    setBad(false);
    setCoin('');
    if (!s.record.includes(symbol)) onSave({ record: [...s.record, symbol] });
  };

  return (
    <Group title={t('of.set.storage')} testId="of-set-storage">
      <p className="srv-pad srv-hint">
        {t('of.set.storageNote')}
        {admin ? '' : ` ${t('of.set.adminOnly')}`}
      </p>
      <ActionRow title={t('of.set.limit')} hint={t('of.set.limitHint')}>
        <select
          className="io-input"
          aria-label={t('of.set.limit')}
          value={choice}
          disabled={off}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'custom') setCustom(String(Math.round(s.maxBytes / MB) || 2048));
            else {
              setCustom(null);
              onSave({ maxBytes: Number(v) * MB });
            }
          }}
        >
          <option value="0">{t('of.set.off')}</option>
          {PRESET_MB.map((mb) => (
            <option key={mb} value={mb}>
              {formatBytes(mb * MB).replace('.0', '')}
            </option>
          ))}
          <option value="custom">{t('of.set.custom')}</option>
        </select>
      </ActionRow>
      {choice === 'custom' ? (
        <form
          className="srv-pad of-actions"
          onSubmit={(e) => {
            e.preventDefault();
            const mb = Number(customMb);
            if (!(mb >= 1)) return;
            onSave({ maxBytes: Math.round(mb) * MB });
            setCustom(null);
          }}
        >
          <input
            className="io-input of-num"
            type="number"
            min={1}
            step={1}
            aria-label={t('of.set.customLabel')}
            value={customMb}
            disabled={off}
            onChange={(e) => setCustom(e.target.value)}
          />
          <span className="srv-hint">MB</span>
          <button type="submit" className="io-btn" disabled={off || !(Number(customMb) >= 1)}>
            {t('of.set.save')}
          </button>
        </form>
      ) : null}
      <ActionRow title={t('of.set.keep')}>
        <select
          className="io-input"
          aria-label={t('of.set.keep')}
          value={s.keepDays ?? 'full'}
          disabled={off}
          onChange={(e) =>
            onSave({ keepDays: e.target.value === 'full' ? null : Number(e.target.value) })
          }
        >
          {[...new Set([...KEEP_DAYS, ...(s.keepDays === null ? [] : [s.keepDays])])].map(
            (days) => (
              <option key={days} value={days}>
                {t('of.set.keepDays', { days })}
              </option>
            ),
          )}
          <option value="full">{t('of.set.keepFull')}</option>
        </select>
      </ActionRow>
      <div className="srv-pad of-record">
        <span>{t('of.set.record')}</span>
        <span className="srv-hint">{t('of.set.recordHint')}</span>
        {s.record.length ? (
          <ul className="of-record-list">
            {s.record.map((symbol) => (
              <li key={symbol}>
                <span>{symbol}</span>
                <button
                  type="button"
                  className="io-icon-btn"
                  aria-label={t('of.set.recordRemove', { symbol })}
                  disabled={off}
                  onClick={() => onSave({ record: s.record.filter((x) => x !== symbol) })}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {admin && !full ? (
          <form
            className="of-actions"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <input
              className="io-input of-coin"
              aria-label={t('of.set.recordLabel')}
              aria-invalid={bad}
              placeholder={t('of.set.recordPlaceholder')}
              autoComplete="off"
              spellCheck={false}
              value={coin}
              disabled={busy}
              onChange={(e) => {
                setCoin(e.target.value);
                setBad(false);
              }}
            />
            <button type="submit" className="io-btn" disabled={busy || !coin.trim()}>
              {t('of.set.recordAdd')}
            </button>
          </form>
        ) : null}
        {bad ? (
          <span className="ds-key-error" role="alert">
            {t('of.set.recordBad')}
          </span>
        ) : null}
      </div>
      <div className="srv-meter-row">
        <div className="of-used">
          <span>{t('of.set.used')}</span>
          <span data-testid="of-used">
            {s.maxBytes
              ? t('of.set.usedOf', {
                  used: formatBytes(s.usedBytes),
                  max: formatBytes(s.maxBytes),
                })
              : formatBytes(s.usedBytes)}
          </span>
        </div>
        {s.maxBytes ? <Meter value={s.usedBytes} max={s.maxBytes} /> : null}
        {s.maxBytes === 0 ? <span className="srv-hint">{t('of.set.offNote')}</span> : null}
        {s.maxBytes > 0 && !s.symbols.length ? (
          <span className="srv-hint">{t('of.set.none')}</span>
        ) : null}
      </div>
      {s.symbols.length ? (
        <ul className="srv-list srv-list-scroll">
          {s.symbols.map((x) => (
            <li key={x.symbol} className="srv-item of-set-item">
              <div className="srv-lead-text">
                <span>{x.symbol}</span>
                <span className="srv-hint">
                  {[
                    formatBytes(x.bytes),
                    t('of.set.since', { date: fmtDate(x.from) }),
                    x.bytesPerDay === null
                      ? null
                      : t('of.set.perDay', { size: formatBytes(Math.round(x.bytesPerDay)) }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {admin && s.usedBytes > 0 ? (
        <div className="srv-pad">
          <button
            type="button"
            className="io-btn io-btn-danger-quiet"
            disabled={busy}
            onClick={onDelete}
          >
            <Trash2 size={14} /> {t('of.set.delete')}
          </button>
        </div>
      ) : null}
    </Group>
  );
}

// ---------------------------------------------------------------------------

/** A value read from the server, with a reload. */
function useLoaded<T>(read: () => Promise<T>, enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      read().then(
        (value) => {
          setData(value);
          setError(null);
        },
        (err: unknown) => setError(errorMessage(err)),
      ),
    [read],
  );
  useEffect(() => {
    if (enabled) void load();
  }, [load, enabled]);
  return { data, error, load };
}

export function SourcesSection() {
  const t = useT();
  const admin = useIsAdmin();
  const settings = useLoaded(fetchFlowSettings);
  const sources = useLoaded(fetchFlowSources, admin);
  const [busy, setBusy] = useState(false);

  const { load: loadSettings } = settings;
  useEffect(() => {
    const timer = setInterval(() => {
      // A tab that is not shown does not poll.
      if (document.visibilityState !== 'hidden') void loadSettings();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [loadSettings]);

  const write = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      getFlowStream().refresh();
    } catch (err) {
      toast(t('of.set.saveFail', { error: errorMessage(err) }), 'error', 6000);
    }
    await settings.load();
    setBusy(false);
  };

  const remove = async () => {
    const ok = await confirmDialog({
      title: t('of.set.deleteTitle'),
      message: t('of.set.deleteText'),
      okLabel: t('of.set.deleteOk'),
      danger: true,
    });
    if (ok) await write(deleteFlowHistory);
  };

  const failed = (error: string, retry: () => void): ReactNode => (
    <ErrorBox message={t('of.set.loadFail', { error })} retry={retry} />
  );
  const s = settings.data;

  return (
    <div className="of-settings" data-testid="of-settings">
      {s ? (
        <CryptoView
          venues={s.venues}
          admin={admin}
          busy={busy}
          onToggle={(id, on) => void write(() => saveFlowSettings({ venues: { [id]: on } }))}
        />
      ) : settings.error ? (
        failed(settings.error, () => void settings.load())
      ) : (
        <Skeleton />
      )}
      <Group title={t('of.set.stocks')} testId="of-set-stocks">
        <p className="srv-pad srv-hint">{t(admin ? 'of.set.stocksNote' : 'of.set.stocksAdmin')}</p>
        {!admin ? null : sources.data ? (
          <StocksView
            data={sources.data}
            initialOpen={sources.data.active}
            onChanged={async () => {
              await sources.load();
              getFlowStream().refresh();
            }}
          />
        ) : sources.error ? (
          failed(sources.error, () => void sources.load())
        ) : (
          <Skeleton />
        )}
      </Group>
      {s ? (
        <StorageView
          storage={s.storage}
          admin={admin}
          busy={busy}
          onSave={(patch) => void write(() => saveFlowSettings(patch))}
          onDelete={() => void remove()}
        />
      ) : null}
    </div>
  );
}
