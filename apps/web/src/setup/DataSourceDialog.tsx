import { Check, CircleAlert, Loader2, Wifi, WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorMessage, isNotConfigured, requestJson } from '../api/client';
import {
  getProviders,
  refreshUsage,
  useUsage,
  type Capabilities,
  type ConfigField,
  type EffectiveLimits,
  type ProviderInfo,
  type ProvidersResponse,
  type Usage,
} from '../api/provider';
import { useIsAdmin } from '../auth/access';
import { useNow } from '../sidebar/hooks';
import { formatResetTime } from '../topbar/BudgetStatus';
import { Modal } from '../ui/Modal';
import { markSetupDone } from './firstRun';
import { ProviderPicker, useChooseProvider } from './ProviderPicker';
import './setup.css';

export type TestResult =
  | { ok: true; symbol: string; price: number; latencyMs: number }
  | { ok: false; symbol: string; error: string; code?: 'not_configured' };

/**
 * First-run step (and "Data source…" later): which market data provider this
 * instance runs on, a connection test, and how to switch to another one.
 */
export default function DataSourceDialog({ onClose, arg }: { onClose: () => void; arg?: unknown }) {
  const firstRun = !!(arg as { firstRun?: unknown } | undefined)?.firstRun;
  // Testing the connection and switching providers are admin-only (the API answers 403 otherwise).
  const admin = useIsAdmin();
  const [info, setInfo] = useState<ProvidersResponse | null>(null);
  const usage = useUsage();
  const now = useNow(60_000);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The test starts on open: the first thing to know is whether data arrives.
  const [test, setTest] = useState<TestResult | 'running'>('running');
  // The page reloads after a switch: the first-run step must not come back on the other side.
  const choose = useChooseProvider(info, markSetupDone);

  const testConnection = () =>
    requestJson<TestResult>('POST', '/providers/test').catch((e: unknown): TestResult => ({
      ok: false,
      symbol: '',
      error: errorMessage(e),
      ...(isNotConfigured(e) ? { code: 'not_configured' as const } : {}),
    }));
  const runTest = () => {
    setTest('running');
    void testConnection().then(setTest);
  };

  useEffect(() => {
    let alive = true;
    getProviders().then(
      (r) => alive && setInfo(r),
      (e: unknown) => alive && setLoadError(errorMessage(e)),
    );
    if (admin) void testConnection().then((r) => alive && setTest(r));
    void refreshUsage(); // the budget bar shows the reading from now, not from a minute ago
    return () => {
      alive = false;
    };
    // `admin` only changes when the auth state arrives, before this dialog can open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = () => {
    markSetupDone();
    onClose();
  };

  return (
    <Modal
      title={firstRun ? 'Welcome to TickerGlass' : 'Data source'}
      onClose={close}
      width={560}
      className="ds-dialog"
      footer={
        <>
          {admin ? (
            <>
              <button
                type="button"
                className="io-btn"
                onClick={runTest}
                disabled={test === 'running'}
              >
                Test connection
              </button>
              <TestStatus test={test} />
            </>
          ) : null}
          <div className="dlg-footer-spacer" />
          <button type="button" className="io-btn io-btn-primary" onClick={close}>
            {firstRun ? 'Start charting' : 'Done'}
          </button>
        </>
      }
    >
      <div className="ds-body">
        <p className="ds-lead">
          {firstRun
            ? 'Pick where market data comes from. You can change it any time in Settings → Data source.'
            : 'The market data provider this instance runs on.'}
        </p>
        {loadError ? (
          <div className="rs-error" role="alert">
            Provider list unavailable: {loadError}
          </div>
        ) : null}
        {info ? (
          <ProviderPicker
            info={info}
            onUse={choose.use}
            busy={choose.busy}
            readOnly={!admin}
            onInfo={(fresh, id) => {
              setInfo(fresh);
              // A key for the provider in use changes what the connection test says.
              if (admin && fresh.active === id) runTest();
            }}
            renderDetails={(p, active) => (
              <ProviderDetails
                p={p}
                active={active}
                limits={info.effectiveLimits}
                usage={usage}
                now={now}
              />
            )}
          />
        ) : null}
      </div>
    </Modal>
  );
}

/** The connection test as a small pill (footer): result and a one-line reason on failure. */
export function TestStatus({ test }: { test: TestResult | 'running' }) {
  if (test === 'running')
    return (
      <div className="ds-test" role="status">
        <Loader2 size={13} className="ds-spin" aria-hidden="true" /> Testing…
      </div>
    );
  const text = test.ok
    ? `Connected · ${test.symbol} ${test.price.toFixed(2)} · ${test.latencyMs} ms`
    : test.code === 'not_configured'
      ? `Not configured: ${test.error}`
      : `No data${test.symbol ? ` for ${test.symbol}` : ''}: ${test.error}`;
  return (
    <div className={`ds-test ${test.ok ? 'ok' : 'fail'}`} role="status" title={text}>
      {test.ok ? (
        <Check size={13} aria-hidden="true" />
      ) : (
        <CircleAlert size={13} aria-hidden="true" />
      )}
      <span className="ds-test-text">{text}</span>
    </div>
  );
}

const MARKET_LABELS: Record<string, string> = {
  us: 'US stocks',
  intl: 'International stocks',
  fx: 'Forex',
  crypto: 'Crypto',
  index: 'Indices',
  futures: 'Futures',
};

/** What the provider offers, as chips: a feature it lacks reads "off". */
function capabilityChips(c: Capabilities): { label: string; on: boolean }[] {
  return [
    { label: 'Live stream', on: c.streaming },
    { label: 'Extended hours', on: c.extendedHistory },
    { label: 'Pre/post quotes', on: c.extendedQuotes },
    { label: 'Adjusted close', on: c.adjustedClose },
    { label: 'Search', on: c.search },
    { label: 'News', on: c.news },
    { label: 'Fundamentals', on: c.fundamentalsInfo },
    { label: 'Statements', on: c.fundamentalsStatements },
    { label: 'Options', on: c.options },
    {
      label: c.events.length ? `Events: ${c.events.join(', ')}` : 'Events',
      on: c.events.length > 0,
    },
  ];
}

export function CapabilityChips({ capabilities }: { capabilities: Capabilities }) {
  return (
    <ul className="ds-chips" aria-label="Capabilities">
      {capabilityChips(capabilities).map((c) => (
        <li
          key={c.label}
          className={`ds-chip ${c.on ? 'on' : 'off'}`}
          aria-label={`${c.label}: ${c.on ? 'available' : 'not available'}`}
        >
          {c.on ? <Check size={11} aria-hidden="true" /> : null}
          {c.label}
        </li>
      ))}
      {capabilities.markets.map((m) => (
        <li key={m} className="ds-chip market">
          {MARKET_LABELS[m] ?? m}
        </li>
      ))}
    </ul>
  );
}

/** One environment setting: its name, the value (never a secret's) and whether it is set. */
export function ConfigLine({ f }: { f: ConfigField }) {
  const state = f.set ? 'set' : f.required ? 'missing' : 'default';
  // A secret is only ever reported as set or missing: its value is not shown even if sent.
  const value = !f.secret && f.value !== null && f.value !== undefined ? String(f.value) : null;
  return (
    <li className="ds-config-line">
      <code>{value === null ? f.env : `${f.env}=${value}`}</code>
      <span className="ds-config-label">{f.label}</span>
      <span className={`ds-badge ${state}`}>{state}</span>
    </li>
  );
}

const LIMIT_SOURCES: Record<EffectiveLimits['source'], string> = {
  plan: 'from your plan',
  env: 'from environment settings',
  calibrated: 'as reported by the provider',
};

export function LimitsSummary({ limits }: { limits: EffectiveLimits }) {
  const daily = limits.dailyCredits ? `${limits.dailyCredits} per day` : 'no daily cap';
  return (
    <p className="ds-limits">
      Budget: {Math.round(limits.creditsPerMin)} credits per minute, {daily} (
      {LIMIT_SOURCES[limits.source]}). Quotes refresh every {limits.quoteTtlS} s, live prices poll
      every {limits.pollIntervalS} s.
    </p>
  );
}

function Meter({
  label,
  value,
  max,
  detail,
}: {
  label: string;
  value: number;
  max: number;
  detail: string;
}) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="ds-meter">
      <div className="ds-meter-head">
        <span>{label}</span>
        <span className="ds-meter-detail">{detail}</span>
      </div>
      <div
        className="ds-meter-track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={Math.min(value, max)}
      >
        <div className={`ds-meter-fill${pct >= 90 ? ' high' : ''}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** Credits used today and left this minute (only for a metered provider). */
export function UsageBar({ usage, now }: { usage: Usage; now: number }) {
  const { daily, minute } = usage;
  return (
    <div className="ds-usage">
      {daily ? (
        <Meter
          label="Credits today"
          value={daily.used}
          max={daily.limit}
          detail={`${daily.used} of ${daily.limit} used, resets ${formatResetTime(new Date(daily.resetAt), new Date(now))}`}
        />
      ) : null}
      <Meter
        label="Credits this minute"
        value={minute.limit - minute.left}
        max={minute.limit}
        detail={`${minute.left} of ${minute.limit} left`}
      />
    </div>
  );
}

/** The disclosure content of a provider row: status, capabilities, settings, budget. */
export function ProviderDetails({
  p,
  active,
  selectedBy,
  limits,
  usage,
  now,
}: {
  p: ProviderInfo;
  active: boolean;
  /** How the provider in use was chosen (shown on its card only). */
  selectedBy?: string | undefined;
  /** Effective limits of the provider in use (shown on its card only). */
  limits?: EffectiveLimits | undefined;
  usage?: Usage | null | undefined;
  now: number;
}) {
  const Net = p.network ? Wifi : WifiOff;
  return (
    <div className="ds-details">
      <p className="ds-meta">
        <Net size={12} aria-hidden="true" /> {p.network ? 'Online' : 'Offline'}
        {p.plan ? <> · Plan: {p.plan}</> : null}
        {selectedBy ? <> · {selectedBy}</> : null}
      </p>
      {p.terms ? <p className="ds-terms">{p.terms}</p> : null}
      <CapabilityChips capabilities={p.capabilities} />
      {p.config.length ? (
        <ul className="ds-config" aria-label={`${p.name} settings`}>
          {p.config.map((f) => (
            <ConfigLine key={f.name} f={f} />
          ))}
        </ul>
      ) : null}
      {active && limits ? <LimitsSummary limits={limits} /> : null}
      {active && usage?.metered ? <UsageBar usage={usage} now={now} /> : null}
    </div>
  );
}
