import { Copy, KeyRound, Plug, TriangleAlert, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { errorMessage } from '../api/client';
import {
  MAX_ACTIVE_TOKENS,
  NAME_MAX_LEN,
  fetchMcpStatus,
  listTokens,
  setMcpEnabled,
  type McpStatus,
  type McpToken,
  type McpTokenCreated,
} from '../api/mcpTokens';
import { useIsAdmin } from '../auth/access';
import { useT } from '../i18n';
import { toast } from '../ui/Toast';
import { Row, Section } from '../dialogs/controls';
import { copyFlow, createFlow, revokeFlow, type Translate } from './mcpActions';
import {
  EXPIRY_OPTIONS,
  claudeCommand,
  formatDate,
  formatDateTime,
  jsonConfig,
  limitReached,
  sortTokens,
  tokenStatus,
  withCreated,
  withRevoked,
  activeCount,
} from './mcpModel';
import { Group, Lead, Switch } from './serverUi';

/** Settings → MCP: the signed-in user's tokens for AI clients (docs/mcp.md). */
export function McpTab() {
  const t = useT();
  const [tokens, setTokens] = useState<McpToken[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [endpoint, setEndpoint] = useState<McpStatus>('unknown');
  const [switching, setSwitching] = useState(false);
  const admin = useIsAdmin();
  // The clock for Active / Expired, taken when the list loads (not on every render).
  const [now, setNow] = useState(() => Date.now());
  const [name, setName] = useState('');
  const [expiry, setExpiry] = useState('never');
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  // The one place the plaintext token lives: component state, never a store or storage. It goes
  // away with "Done", with the next creation, and when the tab (or the dialog) closes.
  const [created, setCreated] = useState<McpTokenCreated | null>(null);

  const load = () =>
    listTokens().then(
      (rows) => {
        setNow(Date.now());
        setTokens(rows);
        setLoadError(null);
      },
      (err: unknown) => setLoadError(errorMessage(err)),
    );

  useEffect(() => {
    let alive = true;
    void load();
    void fetchMcpStatus().then((s) => alive && setEndpoint(s));
    return () => {
      alive = false;
      setCreated(null);
    };
  }, []);

  const toggle = async (on: boolean) => {
    setSwitching(true);
    try {
      setEndpoint(await setMcpEnabled(on));
    } catch (err) {
      toast(t('mcp.switchFail', { error: errorMessage(err) }), 'error', 6000);
    }
    setSwitching(false);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setFormError(null);
    const r = await createFlow(t, name, expiry);
    setBusy(false);
    if ('error' in r) {
      setFormError(r.error);
      return;
    }
    setCreated(r.created);
    setTokens((cur) => withCreated(cur ?? [], r.created));
    setName('');
    setExpiry('never');
  };

  const revoke = async (token: McpToken) => {
    setBusyId(token.id);
    const done = await revokeFlow(t, token);
    setBusyId(null);
    if (done) setTokens((cur) => withRevoked(cur ?? [], token.id, new Date().toISOString()));
    // Refresh either way: a failed revoke may still have changed the server's state.
    await load();
  };

  return (
    <McpView
      t={t}
      tokens={tokens}
      loadError={loadError}
      endpoint={endpoint}
      admin={admin}
      switching={switching}
      onToggle={(on) => void toggle(on)}
      name={name}
      expiry={expiry}
      busy={busy}
      busyId={busyId}
      now={now}
      formError={formError}
      created={created}
      origin={window.location.origin}
      onName={setName}
      onExpiry={setExpiry}
      onSubmit={(e) => void submit(e)}
      onRevoke={(token) => void revoke(token)}
      onCopy={(text) => void copyFlow(t, text)}
      onDismiss={() => setCreated(null)}
      onRetry={() => void load()}
    />
  );
}

export interface McpViewProps {
  t: Translate;
  /** null while loading. */
  tokens: McpToken[] | null;
  loadError: string | null;
  endpoint: McpStatus;
  /** May turn MCP on and off. */
  admin: boolean;
  switching: boolean;
  onToggle: (on: boolean) => void;
  name: string;
  expiry: string;
  busy: boolean;
  busyId: string | null;
  formError: string | null;
  /** The token just created, shown once. */
  created: McpTokenCreated | null;
  origin: string;
  /** Clock (ms) for the Active / Expired split. */
  now: number;
  onName: (v: string) => void;
  onExpiry: (v: string) => void;
  onSubmit: (e: FormEvent) => void;
  onRevoke: (t: McpToken) => void;
  onCopy: (text: string) => void;
  onDismiss: () => void;
  onRetry: () => void;
}

export function McpView(p: McpViewProps) {
  const { t, tokens, now } = p;
  const full = tokens ? limitReached(tokens, now) : false;
  return (
    <>
      <Section title={t('settings.tab.mcp')}>
        <p className="dlg-note">{t('mcp.intro')}</p>
        {p.endpoint === 'unknown' ? null : (
          <Group testId="mcp-status">
            <Lead
              icon={Plug}
              title={t('mcp.switch')}
              detail={t(p.endpoint === 'on' ? 'mcp.on' : p.admin ? 'mcp.offAdmin' : 'mcp.offUser')}
            >
              {p.admin ? (
                <Switch
                  label={t('mcp.switch')}
                  checked={p.endpoint === 'on'}
                  disabled={p.switching}
                  onChange={p.onToggle}
                />
              ) : null}
            </Lead>
          </Group>
        )}
      </Section>

      {p.created ? <Reveal {...p} created={p.created} /> : null}

      <Section title={t('mcp.tokens')}>
        {p.loadError && !tokens ? (
          <div className="mcp-error" role="alert">
            <p>{t('mcp.loadFail', { error: p.loadError })}</p>
            <button type="button" className="io-btn" onClick={p.onRetry}>
              {t('mcp.retry')}
            </button>
          </div>
        ) : !tokens ? (
          <p className="dlg-note">{t('mcp.loading')}</p>
        ) : tokens.length === 0 ? (
          <div className="rs-empty" data-testid="mcp-empty">
            <KeyRound size={20} />
            <div className="rs-empty-title">{t('mcp.empty.title')}</div>
            <div className="rs-empty-text">{t('mcp.empty.text')}</div>
          </div>
        ) : (
          <>
            <div className="srv-row">
              <span className="srv-label">{t('mcp.active')}</span>
              <span className="srv-value rs-num" data-testid="mcp-count">
                {t('mcp.activeCount', { count: activeCount(tokens, now), max: MAX_ACTIVE_TOKENS })}
              </span>
            </div>
            <ul className="usr-list" aria-label={t('mcp.tokens')}>
              {sortTokens(tokens, now).map((tok) => (
                <TokenRow key={tok.id} {...p} token={tok} now={now} />
              ))}
            </ul>
          </>
        )}
      </Section>

      <Section title={t('mcp.add')}>
        <form onSubmit={p.onSubmit}>
          <Row label={t('mcp.name')} htmlFor="mcp-new-name">
            <input
              id="mcp-new-name"
              className="io-input"
              value={p.name}
              maxLength={NAME_MAX_LEN}
              placeholder={t('mcp.namePlaceholder')}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => p.onName(e.target.value)}
              disabled={p.busy}
            />
          </Row>
          <Row label={t('mcp.expiry')} htmlFor="mcp-new-expiry">
            <select
              id="mcp-new-expiry"
              className="io-input dlg-select"
              value={p.expiry}
              onChange={(e) => p.onExpiry(e.target.value)}
              disabled={p.busy}
            >
              {EXPIRY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {t(o.label)}
                </option>
              ))}
            </select>
          </Row>
          {full ? (
            <p className="usr-error" role="alert">
              {t('mcp.error.limit')}
            </p>
          ) : null}
          {p.formError ? (
            <p className="usr-error" role="alert" data-testid="mcp-form-error">
              {p.formError}
            </p>
          ) : null}
          <div className="usr-actions">
            <button
              type="submit"
              className="io-btn io-btn-primary"
              disabled={p.busy || full || !p.name.trim()}
            >
              <KeyRound size={14} /> {t('mcp.create')}
            </button>
          </div>
        </form>
        <p className="dlg-note">{t('mcp.help')}</p>
      </Section>
    </>
  );
}

function TokenRow({
  t,
  token,
  busyId,
  now,
  onRevoke,
}: McpViewProps & { token: McpToken; now: number }) {
  const status = tokenStatus(token, now);
  const live = status === 'active';
  return (
    <li className={`usr-row${live ? '' : ' disabled'}`} data-status={status}>
      <div className="usr-main">
        <span className="usr-name">
          {token.name}
          <span className={`usr-tag${live ? '' : ' usr-tag-off'}`}>
            {t(`mcp.status.${status}`)}
          </span>
        </span>
        <span className="usr-sub">
          {t('mcp.createdOn', { when: formatDate(token.createdAt) })}
          {' · '}
          {token.lastUsedAt
            ? t('mcp.lastUsed', { when: formatDateTime(token.lastUsedAt) })
            : t('mcp.neverUsed')}
          {' · '}
          {token.expiresAt
            ? t(status === 'expired' ? 'mcp.expiredOn' : 'mcp.expiresOn', {
                when: formatDate(token.expiresAt),
              })
            : t('mcp.noExpiry')}
        </span>
      </div>
      {status === 'revoked' ? null : (
        <button
          type="button"
          className="io-btn"
          disabled={busyId === token.id}
          aria-label={t('mcp.revokeOf', { name: token.name })}
          title={t('mcp.revoke')}
          onClick={() => onRevoke(token)}
        >
          <Trash2 size={14} />
        </button>
      )}
    </li>
  );
}

/** The new token, once, with the commands that use it. */
function Reveal({
  t,
  created,
  origin,
  onCopy,
  onDismiss,
}: McpViewProps & { created: McpTokenCreated }) {
  const command = claudeCommand(origin, created.token);
  const config = jsonConfig(origin, created.token);
  return (
    <Section title={t('mcp.reveal.title')}>
      <div className="mcp-reveal" data-testid="mcp-reveal">
        <p className="mcp-warning" role="status">
          <TriangleAlert size={14} className="srv-inline-icon" />
          {t('mcp.reveal.warning')}
        </p>
        <div className="mcp-copy-row">
          <input
            className="io-input mcp-token"
            readOnly
            spellCheck={false}
            aria-label={t('mcp.copyToken')}
            value={created.token}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button type="button" className="io-btn" onClick={() => onCopy(created.token)}>
            <Copy size={14} /> {t('mcp.copy')}
          </button>
        </div>
        <Snippet
          title={t('mcp.connect.claude')}
          text={command}
          label={t('mcp.copyCommand')}
          copy={t('mcp.copy')}
          onCopy={onCopy}
        />
        <Snippet
          title={t('mcp.connect.json')}
          text={config}
          label={t('mcp.copyConfig')}
          copy={t('mcp.copy')}
          onCopy={onCopy}
        />
        <p className="dlg-note">{t('mcp.connect.note')}</p>
        <div className="usr-actions">
          <button type="button" className="io-btn" onClick={onDismiss}>
            {t('mcp.reveal.done')}
          </button>
        </div>
      </div>
    </Section>
  );
}

function Snippet({
  title,
  text,
  label,
  copy,
  onCopy,
}: {
  title: string;
  text: string;
  label: string;
  copy: string;
  onCopy: (text: string) => void;
}) {
  return (
    <div className="mcp-snippet">
      <div className="mcp-snippet-head">
        <span>{title}</span>
        <button
          type="button"
          className="io-btn"
          aria-label={label}
          title={label}
          onClick={() => onCopy(text)}
        >
          <Copy size={14} /> {copy}
        </button>
      </div>
      <pre className="mcp-pre">{text}</pre>
    </div>
  );
}
