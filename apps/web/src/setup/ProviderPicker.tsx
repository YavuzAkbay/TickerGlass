import { ChevronDown, Copy } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { errorMessage } from '../api/client';
import { useIsAdmin } from '../auth/access';
import { getProviders, type ProviderInfo, type ProvidersResponse } from '../api/provider';
import { toast } from '../ui/Toast';
import { ProviderKeyForm } from './ProviderKeyForm';
import { groupProviders, providerTags } from './providerModel';
import { chooseProvider } from './switchProvider';
import './setup.css';

/** How the provider in use was chosen, as a short note. */
export function selectedByText(info: Pick<ProvidersResponse, 'selectedBy' | 'setting'>): string {
  if (info.selectedBy === 'ui') return 'selected in app';
  if (info.selectedBy === 'env') return `from ${info.setting}`;
  return 'default';
}

/** Why the picker cannot switch (null when it can). */
export function lockedText(info: Pick<ProvidersResponse, 'switchable' | 'active'>): string | null {
  if (info.switchable) return null;
  return info.active === null
    ? 'This API runs on a custom provider; it cannot be switched here.'
    : 'Switching is disabled (PROVIDER_SWITCHING=false).';
}

/** Where the provider is picked when the app cannot switch it: the setting, with a copy button. */
export function EnvSwitch({ p, setting }: { p: ProviderInfo; setting: string }) {
  const line = `${setting}=${p.id}`;
  return (
    <div className="ds-switch">
      <span>To use it, set</span>
      <code>{line}</code>
      <button
        type="button"
        className="io-icon-btn ds-copy"
        aria-label={`Copy ${line}`}
        title="Copy"
        onClick={() => {
          void navigator.clipboard?.writeText(line).then(
            () => toast('Copied', 'success'),
            () => toast(line),
          );
        }}
      >
        <Copy size={14} />
      </button>
      <span>in the server environment and restart the API.</span>
    </div>
  );
}

/** Ask, switch and reload for the picker and the dialog; `busy` while that is under way. */
export function useChooseProvider(
  info: ProvidersResponse | null,
  beforeSwitch?: () => void | Promise<void>,
): {
  busy: boolean;
  /** Resolves true once switched (the reload is under way), false when cancelled or refused. */
  use: (p: ProviderInfo) => Promise<boolean>;
} {
  const [busy, setBusy] = useState(false);
  const use = async (p: ProviderInfo): Promise<boolean> => {
    if (!info || busy) return false;
    setBusy(true);
    try {
      return await chooseProvider(p, info, beforeSwitch ? { beforeSwitch } : {});
    } finally {
      setBusy(false);
    }
  };
  return { busy, use };
}

/**
 * Every provider in groups (free, bring your own key, testing) as selectable rows. Choosing a
 * configured one switches to it (the caller's `onUse`); one that needs a key shows the key form
 * and switches once the key is saved. Without admin rights: a plain list. With switching off:
 * the env setting that picks the provider.
 */
export function ProviderPicker({
  info,
  onUse,
  busy,
  readOnly,
  onInfo,
  renderDetails,
}: {
  info: ProvidersResponse;
  onUse: (p: ProviderInfo) => Promise<boolean> | void;
  busy?: boolean | undefined;
  /** Non-admins: see the providers, no switching, no key entry and no how-to-switch hints. */
  readOnly?: boolean | undefined;
  /** A key was saved or removed: the fresh providers answer, `id` the provider it concerned. */
  onInfo?: ((info: ProvidersResponse, id: string) => void) | undefined;
  /** The collapsible technical details of a row (absent: no disclosure). */
  renderDetails?: ((p: ProviderInfo, active: boolean) => ReactNode) | undefined;
}) {
  const locked = readOnly ? null : lockedText(info);
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const selectedId = picked ?? info.active;

  const select = (p: ProviderInfo) => {
    setPicked(p.id);
    if (readOnly || locked !== null || info.active === p.id || !p.configured) return;
    void Promise.resolve(onUse(p)).then((switched) => {
      if (switched === false) setPicked(null); // cancelled: the highlight goes back to the one in use
    });
  };

  const saved = (id: string, fresh: ProvidersResponse) => {
    onInfo?.(fresh, id);
    const p = fresh.providers.find((x) => x.id === id);
    // The user picked this provider to use it: now that it has its key, carry on.
    if (p && p.configured && fresh.active !== id && fresh.switchable && selectedId === id) {
      void Promise.resolve(onUse(p)).then((switched) => {
        if (switched === false) setPicked(null);
      });
    }
  };

  return (
    <div className="ds-picker">
      {locked ? <p className="ds-note">{locked}</p> : null}
      <div role="group" aria-label="Data providers" className="ds-groups">
        {groupProviders(info).map((g) => (
          <section key={g.key} className="ds-group" aria-label={g.title}>
            <h3 className="ds-group-title">{g.title}</h3>
            <ul className="ds-list">
              {g.providers.map((p) => {
                const active = info.active === p.id;
                const selected = selectedId === p.id;
                const body = (
                  <>
                    <span className="ds-row-head">
                      <span className="ds-name">{p.name}</span>
                      {active ? (
                        <span className="ds-selected">({selectedByText(info)})</span>
                      ) : null}
                      <span className="ds-tags">
                        {providerTags(p).map((t) => (
                          <span key={t} className="ds-tag">
                            {t}
                          </span>
                        ))}
                        {active ? <span className="ds-tag ds-in-use">In use</span> : null}
                      </span>
                    </span>
                    <span className="ds-desc">{p.description}</span>
                  </>
                );
                return (
                  <li
                    key={p.id}
                    className={`ds-card${active ? ' active' : ''}${selected && !active ? ' selected' : ''}`}
                    aria-current={active || undefined}
                  >
                    {readOnly ? (
                      <div className="ds-row">{body}</div>
                    ) : (
                      <button
                        type="button"
                        className="ds-row"
                        aria-pressed={selected}
                        disabled={busy && !selected}
                        onClick={() => select(p)}
                      >
                        {body}
                      </button>
                    )}
                    {!readOnly && selected ? (
                      <div className="ds-extra">
                        <ProviderKeyForm p={p} onSaved={(fresh) => saved(p.id, fresh)} />
                        {locked !== null && !active ? (
                          <EnvSwitch p={p} setting={info.setting} />
                        ) : null}
                      </div>
                    ) : null}
                    {renderDetails ? (
                      <div className="ds-extra">
                        <button
                          type="button"
                          className="ds-details-toggle"
                          aria-expanded={open === p.id}
                          aria-label={`Details of ${p.name}`}
                          onClick={() => setOpen(open === p.id ? null : p.id)}
                        >
                          Details{' '}
                          <ChevronDown
                            size={14}
                            className={open === p.id ? 'ds-rot' : ''}
                            aria-hidden="true"
                          />
                        </button>
                        {open === p.id ? renderDetails(p, active) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

/** Settings "Data source" tab: the picker, loaded on open. Applies at once, not with Ok. */
export function DataSourcePicker({
  beforeSwitch,
}: {
  /** See `SwitchDeps.beforeSwitch`. */
  beforeSwitch?: () => void | Promise<void>;
}) {
  const [info, setInfo] = useState<ProvidersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy, use } = useChooseProvider(info, beforeSwitch);
  const admin = useIsAdmin();

  useEffect(() => {
    let alive = true;
    getProviders().then(
      (r) => alive && setInfo(r),
      (e: unknown) => alive && setError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, []);

  return (
    <>
      {error ? (
        <div className="rs-error" role="alert">
          Provider list unavailable: {error}
        </div>
      ) : null}
      {info ? (
        <ProviderPicker
          info={info}
          onUse={use}
          busy={busy}
          readOnly={!admin}
          onInfo={(fresh) => setInfo(fresh)}
        />
      ) : null}
    </>
  );
}
