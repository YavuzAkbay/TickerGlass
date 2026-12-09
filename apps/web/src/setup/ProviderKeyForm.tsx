import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { useId, useState } from 'react';
import type { ProviderInfo, ProvidersResponse } from '../api/provider';
import { keyState, removeKeys, requiredFields, saveKeys, type SaveResult } from './providerModel';
import './setup.css';

/**
 * Where a provider's API key lives: inputs while it is missing, "Key saved" with Replace /
 * Remove once saved in the app, a read-only note when the server environment sets it.
 * Admin-only: the caller does not render it otherwise. A save takes effect at once.
 */
export function ProviderKeyForm({
  p,
  onSaved,
}: {
  p: ProviderInfo;
  /** The server accepted a change: its fresh `GET /providers` body. */
  onSaved: (info: ProvidersResponse) => void;
}) {
  const state = keyState(p);
  const [replacing, setReplacing] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const uid = useId();
  if (state === 'none') return null;

  const editing = state === 'missing' || replacing;
  const fields = requiredFields(p).filter((f) =>
    state === 'missing' ? !f.set : f.source === 'app',
  );

  const finish = async (run: Promise<SaveResult> | SaveResult) => {
    setBusy(true);
    setError(null);
    const r = await run;
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setDraft({});
    setReplacing(false);
    onSaved(r.info);
  };

  if (!editing) {
    return (
      <div className="ds-key" data-testid="key-state">
        {state === 'saved' ? (
          <>
            <KeyRound size={13} aria-hidden="true" />
            <span>Key saved</span>
            <button type="button" className="ds-link" onClick={() => setReplacing(true)}>
              Replace
            </button>
            <button
              type="button"
              className="ds-link"
              disabled={busy}
              onClick={() => void finish(removeKeys(p))}
            >
              Remove
            </button>
          </>
        ) : (
          <>
            <KeyRound size={13} aria-hidden="true" />
            <span>Set by server environment</span>
          </>
        )}
        {error ? (
          <span className="ds-key-error" role="alert">
            {error}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <form
      className="ds-key-form"
      onSubmit={(e) => {
        e.preventDefault();
        void finish(saveKeys(p, fields, draft));
      }}
    >
      {fields.map((f) => {
        const id = `${uid}-${f.name}`;
        const visible = !f.secret || shown[f.name] === true;
        return (
          <div className="ds-key-field" key={f.name}>
            <label htmlFor={id}>{f.label}</label>
            <div className="ds-key-input">
              <input
                id={id}
                className="io-input"
                type={visible ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                value={draft[f.name] ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, [f.name]: e.target.value }))}
              />
              {f.secret ? (
                <button
                  type="button"
                  className="io-icon-btn"
                  aria-label={`${visible ? 'Hide' : 'Show'} ${f.label.toLowerCase()}`}
                  onClick={() => setShown((s) => ({ ...s, [f.name]: !visible }))}
                >
                  {visible ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
      {error ? (
        <div className="ds-key-error" role="alert">
          {error}
        </div>
      ) : null}
      <div className="ds-key-actions">
        <button type="submit" className="io-btn" disabled={busy}>
          Save key
        </button>
        {replacing ? (
          <button
            type="button"
            className="ds-link"
            onClick={() => {
              setReplacing(false);
              setError(null);
            }}
          >
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}
