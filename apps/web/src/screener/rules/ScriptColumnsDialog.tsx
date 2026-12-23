import { LoaderCircle, Pencil, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PRICE_SOURCES, type InputDef, type InputValueMap } from '@tickerglass/indicators';
import { Row } from '../../dialogs/controls';
import { useT } from '../../i18n';
import { SOURCE_LABELS } from '../../indicators/model';
import { InputControl } from '../../inspector/IndicatorSettings';
import { useScriptsStore } from '../../scripts/store';
import { useUiStore } from '../../store/ui';
import { Modal } from '../../ui/Modal';
import { confirmDialog } from '../../ui/Prompt';
import { Reveal } from '../../ui/Reveal';
import { Skeleton } from '../../ui/Skeleton';
import { toast } from '../../ui/Toast';
import {
  BLOCK_KEYS,
  createScriptColumn,
  deleteScriptColumn,
  filterUsesScript,
  formBody,
  hasNewValues,
  initialForm,
  listScriptColumns,
  MAX_SCRIPT_COLUMNS,
  MAX_SCRIPT_NAME,
  needsPolling,
  pickOutput,
  pickScript,
  SCRIPT_POLL_MS,
  scriptChoices,
  scriptErrorText,
  updateScriptColumn,
  type ScriptChoice,
  type ScriptColumn,
  type ScriptColumnBody,
  type ScriptColumnsResponse,
  type ScriptForm,
} from '../server/scriptColumns';
import type { Group } from '../server/types';
import './rules.css';

interface Props {
  /** What the screen reads now: deleting a column it uses is warned about. */
  usage: { filter: Group | null; columns: readonly string[]; sort: string };
  /** A column was saved or deleted, or has new values: re-read the fields and the scan. */
  onChanged: () => void;
  onClose: () => void;
}

/** Manager of the script columns. The list is polled only while something is being computed. */
export function ScriptColumnsDialog({ usage, onChanged, onClose }: Props) {
  const t = useT();
  const scripts = useScriptsStore((s) => s.scripts);
  const scriptsLoaded = useScriptsStore((s) => s.loaded);
  const [data, setData] = useState<ScriptColumnsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** `null` = the list; `{column: null}` = a new column. */
  const [editing, setEditing] = useState<{ column: ScriptColumn | null } | null>(null);
  // Bumped to read the list again (poll, retry, after a change).
  const [tick, setTick] = useState(0);
  const columns = useRef<ScriptColumn[] | null>(null);
  const changed = useRef(onChanged);
  const root = useRef<HTMLDivElement>(null);
  /** Where the focus goes once the list is back: `add` (or Close) or a column id to edit. */
  const focusTo = useRef<string | null>(null);
  const retried = useRef(false);
  /** A retry is reading the list; a delete is running for this column. */
  const [retrying, setRetrying] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  // After every render: each change that sets `focusTo` also renders.
  useEffect(() => {
    const key = focusTo.current;
    if (!key || editing) return;
    const find = (name: string) =>
      root.current?.querySelector<HTMLElement>(`[data-focus="${name}"]:not(:disabled)`);
    (find(key) ?? find('close'))?.focus();
    focusTo.current = null;
  });
  useEffect(() => {
    changed.current = onChanged;
  });
  // The catalog may have moved on while the dialog was closed, and again while it is open.
  useEffect(() => {
    changed.current();
    return () => changed.current();
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      timer = setTimeout(() => setTick((n) => n + 1), SCRIPT_POLL_MS);
    };
    listScriptColumns({ signal: ctrl.signal }).then(
      (next) => {
        if (ctrl.signal.aborted) return;
        if (columns.current && hasNewValues(columns.current, next.columns)) changed.current();
        columns.current = next.columns;
        setData(next);
        setError(null);
        setRetrying(false);
        if (retried.current) focusTo.current = 'add';
        retried.current = false;
        if (needsPolling(next.columns)) again();
      },
      (e) => {
        if (ctrl.signal.aborted) return;
        setError(scriptErrorText(e, t));
        setRetrying(false);
        if (columns.current && needsPolling(columns.current)) again();
      },
    );
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [tick, t]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  const afterChange = () => {
    reload();
    changed.current();
  };

  const closeForm = () => {
    focusTo.current = editing?.column?.id ?? 'add';
    setEditing(null);
  };

  const save = async (body: ScriptColumnBody) => {
    const id = editing?.column?.id;
    if (id) await updateScriptColumn(id, body);
    else await createScriptColumn(body);
    closeForm();
    afterChange();
  };

  const remove = async (column: ScriptColumn) => {
    const used =
      filterUsesScript(usage.filter, column.fieldId) ||
      usage.columns.includes(column.fieldId) ||
      usage.sort === column.fieldId;
    const ok = await confirmDialog({
      title: t('scr.sc.deleteTitle'),
      message: t(used ? 'scr.sc.deleteUsed' : 'scr.sc.deleteConfirm', { name: column.name }),
      okLabel: t('scr.sc.deleteOk'),
      danger: true,
    });
    if (!ok) return;
    setDeleting(column.id);
    try {
      await deleteScriptColumn(column.id);
      // Gone at once, so the focus does not sit on a row that is about to vanish.
      setData((d) => d && { ...d, columns: d.columns.filter((c) => c.id !== column.id) });
      focusTo.current = 'add';
      afterChange();
    } catch (e) {
      toast(scriptErrorText(e, t), 'error');
    } finally {
      setDeleting(null);
    }
  };

  const choices = scriptChoices(scripts);
  return (
    <Modal title={t('scr.sc.title')} onClose={onClose} width={480} className="io-prompt">
      <div ref={root}>
        {editing ? (
          <ScriptColumnForm
            choices={choices}
            column={editing.column}
            onSave={save}
            onCancel={closeForm}
          />
        ) : (
          <ScriptColumnsList
            data={data}
            error={error}
            choices={scriptsLoaded ? choices : null}
            retrying={retrying}
            deleting={deleting}
            onRetry={() => {
              setRetrying(true);
              retried.current = true;
              reload();
            }}
            onAdd={() => setEditing({ column: null })}
            onEdit={(column) => setEditing({ column })}
            onDelete={(column) => void remove(column)}
            onOpenEditor={() => {
              onClose();
              useUiStore.getState().openDialog('scriptEditor', { new: true });
            }}
            onClose={onClose}
          />
        )}
      </div>
    </Modal>
  );
}

interface ListProps {
  data: ScriptColumnsResponse | null;
  error: string | null;
  /** Null while the scripts are still loading. */
  choices: readonly ScriptChoice[] | null;
  retrying?: boolean;
  /** Id of the column being deleted. */
  deleting?: string | null;
  onRetry: () => void;
  onAdd: () => void;
  onEdit: (column: ScriptColumn) => void;
  onDelete: (column: ScriptColumn) => void;
  onOpenEditor: () => void;
  onClose: () => void;
}

export function ScriptColumnsList({
  data,
  error,
  choices,
  retrying = false,
  deleting = null,
  onRetry,
  onAdd,
  onEdit,
  onDelete,
  onOpenEditor,
  onClose,
}: ListProps) {
  const t = useT();
  const max = data?.max ?? MAX_SCRIPT_COLUMNS;
  const full = !!data && data.columns.length >= max;
  const noScripts = choices?.length === 0;
  const unusable = !!choices?.length && choices.every((c) => c.blocked);
  return (
    <div className="scc-body io-enter" data-testid="sc-list">
      <Reveal open={!!error}>
        <div className="scc-actions">
          <span className="scc-error" role="alert">
            {error}
          </span>
          <button type="button" className="io-btn" disabled={retrying} onClick={onRetry}>
            {retrying ? <LoaderCircle size={14} className="io-spin" aria-hidden="true" /> : null}
            {t('scr.sc.retry')}
          </button>
        </div>
      </Reveal>
      <Reveal open={!!data && !data.serviceOnline}>
        <div className="scc-offline" role="status" data-testid="sc-offline">
          <div>{t('scr.sc.offline')}</div>
          <div className="scc-note">{t('scr.sc.offlineHint')}</div>
        </div>
      </Reveal>
      {!data ? (
        error ? null : (
          <div role="status" aria-label={t('scr.sc.loading')}>
            <Skeleton />
          </div>
        )
      ) : data.columns.length ? (
        <ul className="scc-list">
          {data.columns.map((c) => (
            <li key={c.id} className="scc-item">
              <div className="scc-item-text">
                <span className="scc-name">{c.name}</span>
                <span className="scc-note">
                  {c.scriptName ?? t('scr.sc.gone')} · {c.outputTitle ?? c.output}
                </span>
                <span className="scc-note">
                  {t(`scr.sc.status.${c.status}`)}
                  {c.computedAt !== null
                    ? ` · ${t('scr.sc.updated', { time: new Date(c.computedAt * 1000).toLocaleString() })}`
                    : ''}
                  {c.failed > 0 ? ` · ${t('scr.sc.failed', { n: c.failed })}` : ''}
                </span>
                {c.error ? (
                  // Focusable: a long message scrolls.
                  <span className="scc-error" tabIndex={0}>
                    {c.error}
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                className="rb-icon-btn"
                data-focus={c.id}
                aria-label={t('scr.sc.edit', { name: c.name })}
                title={t('scr.sc.edit', { name: c.name })}
                onClick={() => onEdit(c)}
              >
                <Pencil size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="rb-icon-btn"
                aria-label={t('scr.sc.delete', { name: c.name })}
                title={t('scr.sc.delete', { name: c.name })}
                disabled={deleting === c.id}
                onClick={() => onDelete(c)}
              >
                {deleting === c.id ? (
                  <LoaderCircle size={13} className="io-spin" aria-hidden="true" />
                ) : (
                  <Trash2 size={13} aria-hidden="true" />
                )}
              </button>
            </li>
          ))}
        </ul>
      ) : noScripts ? (
        <div className="scc-note">{t('scr.sc.noScripts')}</div>
      ) : unusable ? null : (
        <div className="scc-note">{t('scr.sc.none')}</div>
      )}
      {unusable ? (
        <div className="scc-note" data-testid="sc-unusable">
          {t('scr.sc.noneUsable')}
          <ul>
            {choices.map((c) => (
              <li key={c.id}>
                {c.name}: {c.blocked ? t(BLOCK_KEYS[c.blocked]) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {full ? <div className="scc-note">{t('scr.sc.limit', { max })}</div> : null}
      <div className="scc-actions">
        {noScripts || unusable ? (
          <button type="button" className="io-btn" onClick={onOpenEditor}>
            {t('scr.sc.openEditor')}
          </button>
        ) : null}
        <div className="io-spacer" />
        <button type="button" className="io-btn" data-focus="close" autoFocus onClick={onClose}>
          {t('scr.sc.close')}
        </button>
        <button
          type="button"
          className="io-btn io-btn-primary"
          data-testid="sc-add"
          data-focus="add"
          disabled={!data || full || noScripts || unusable || !choices}
          onClick={onAdd}
        >
          {t('scr.sc.addButton')}
        </button>
      </div>
    </div>
  );
}

interface FormProps {
  choices: readonly ScriptChoice[];
  column: ScriptColumn | null;
  /** Rejects with the API error, which the form shows. */
  onSave: (body: ScriptColumnBody) => Promise<void>;
  onCancel: () => void;
}

export function ScriptColumnForm({ choices, column, onSave, onCancel }: FormProps) {
  const t = useT();
  const [form, setForm] = useState<ScriptForm>(() => initialForm(choices, column));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  // The disabled Save button dropped the focus: after a failed save go to the name.
  useEffect(() => {
    if (error && !busy) nameRef.current?.focus();
  }, [error, busy]);
  // Escape goes back to the list; taken in the capture phase, before the dialog closes.
  const cancel = useRef(onCancel);
  useEffect(() => {
    cancel.current = onCancel;
  });
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      cancel.current();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  const choice = choices.find((c) => c.id === form.scriptId);
  const body = formBody(form, choices);
  const inputs = Object.entries(choice?.def?.inputs ?? {}).filter(([, d]) => d.kind !== 'color');
  const setInput = (key: string, v: InputValueMap[string]) =>
    setForm((f) => ({ ...f, inputs: { ...f.inputs, [key]: v } }));
  const submit = async () => {
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(body);
    } catch (e) {
      setError(scriptErrorText(e, t));
      setBusy(false);
    }
  };
  return (
    <form
      className="scc-body io-enter"
      data-testid="sc-form"
      aria-label={t(column ? 'scr.sc.editTitle' : 'scr.sc.newTitle')}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="scc-name">{t(column ? 'scr.sc.editTitle' : 'scr.sc.newTitle')}</div>
      <Row label={t('scr.sc.script')} htmlFor="sc-script">
        <select
          id="sc-script"
          className="io-input dlg-select"
          autoFocus
          value={form.scriptId}
          onChange={(e) => {
            const next = choices.find((c) => c.id === e.target.value);
            if (next) setForm((f) => pickScript(f, next));
          }}
        >
          {!choice ? (
            <option value={form.scriptId} disabled>
              {column ? t('scr.sc.gone') : '—'}
            </option>
          ) : null}
          {choices.map((c) => (
            <option key={c.id} value={c.id} disabled={!!c.blocked}>
              {c.blocked ? `${c.name} (${t(BLOCK_KEYS[c.blocked])})` : c.name}
            </option>
          ))}
        </select>
      </Row>
      <Row label={t('scr.sc.output')} htmlFor="sc-output">
        <select
          id="sc-output"
          className="io-input dlg-select"
          value={form.output}
          disabled={!choice?.def}
          onChange={(e) => {
            if (choice) setForm((f) => pickOutput(f, choice, e.target.value));
          }}
        >
          {(choice?.outputs ?? []).map((o) => (
            <option key={o.id} value={o.id}>
              {o.title}
            </option>
          ))}
        </select>
      </Row>
      {inputs.length ? (
        <fieldset className="dlg-section scc-inputs" aria-label={t('scr.sc.inputs')}>
          {inputs.map(([key, def]) => (
            <ScriptInput
              // A new script starts its number boxes over.
              key={`${form.scriptId}:${key}`}
              id={`sc-in-${key}`}
              def={def}
              value={form.inputs[key]}
              onChange={(v) => setInput(key, v)}
            />
          ))}
        </fieldset>
      ) : null}
      <Row label={t('scr.sc.name')} htmlFor="sc-name">
        <input
          id="sc-name"
          ref={nameRef}
          className="io-input"
          maxLength={MAX_SCRIPT_NAME}
          value={form.name}
          onChange={(e) => setForm((f) => ({ ...f, name: e.target.value, named: true }))}
        />
      </Row>
      <Reveal open={!!choice?.blocked}>
        <div className="scc-error">{choice?.blocked ? t(BLOCK_KEYS[choice.blocked]) : null}</div>
      </Reveal>
      <Reveal open={!!error}>
        <div className="scc-error" role="alert">
          {error}
        </div>
      </Reveal>
      <div className="scc-actions">
        <div className="io-spacer" />
        <button type="button" className="io-btn" onClick={onCancel}>
          {t('scr.sc.cancel')}
        </button>
        <button type="submit" className="io-btn io-btn-primary" disabled={!body || busy}>
          {busy ? <LoaderCircle size={14} className="io-spin" aria-hidden="true" /> : null}
          {t('scr.sc.save')}
        </button>
      </div>
    </form>
  );
}

/** One script input: the Inspector's control; scripts read price sources only. */
function ScriptInput({
  id,
  def,
  value,
  onChange,
}: {
  id: string;
  def: InputDef;
  value: InputValueMap[string] | undefined;
  onChange: (v: InputValueMap[string]) => void;
}) {
  const control =
    def.kind === 'source' ? (
      <select
        id={id}
        className="io-input dlg-select"
        value={typeof value === 'string' ? value : String(def.default)}
        onChange={(e) => onChange(e.target.value)}
      >
        {PRICE_SOURCES.map((s) => (
          <option key={s} value={s}>
            {SOURCE_LABELS[s]}
          </option>
        ))}
      </select>
    ) : (
      <InputControl id={id} def={def} value={value} onChange={onChange} />
    );
  // A checkbox carries its own label.
  return def.kind === 'bool' ? (
    control
  ) : (
    <Row label={def.label} htmlFor={id}>
      {control}
    </Row>
  );
}
