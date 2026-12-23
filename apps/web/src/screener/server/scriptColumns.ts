/**
 * Script columns (roadmap v4 D7c): one plot output of a user script, computed by the alerts
 * service for the whole universe and scanned like a number field (`script:<columnId>`).
 * Typed client of `/api/screener/scripts` and the pure logic behind the manager dialog.
 */
import {
  coerceInputs,
  definitionFromManifest,
  parseManifest,
  type AnyIndicatorDefinition,
  type InputValueMap,
} from '@tickerglass/indicators';
import { ApiError, errorMessage, requestJson, type RequestOptions } from '../../api/client';
import type { UserScript } from '../../api/types';
import type { MessageKey } from '../../i18n';
import type { FieldDef, Group, Rule, ScreenSpec } from './types';

export const SCRIPT_FIELD_PREFIX = 'script:';
export const MAX_SCRIPT_COLUMNS = 5;
export const MAX_SCRIPT_NAME = 60;
export const SCRIPT_POLL_MS = 10_000;
/** The page's own poll while a used column is not up to date. */
export const SCRIPT_WATCH_MS = 30_000;

export type ScriptColumnStatus = 'waiting' | 'running' | 'ready' | 'stale' | 'error';

export interface ScriptColumn {
  id: string;
  fieldId: string;
  scriptId: string;
  scriptName: string | null;
  output: string;
  outputTitle: string | null;
  inputs: InputValueMap;
  name: string;
  status: ScriptColumnStatus;
  error: string | null;
  /** Unix seconds. */
  computedAt: number | null;
  failed: number;
  covered: number;
}

export interface ScriptColumnsResponse {
  columns: ScriptColumn[];
  max: number;
  serviceOnline: boolean;
}

export interface ScriptColumnBody {
  scriptId: string;
  output: string;
  inputs: InputValueMap;
  name: string;
}

// ------------------------------------------------------------ API

type Opts = Pick<RequestOptions, 'signal'>;
const PATH = '/screener/scripts';
const seg = encodeURIComponent;

export const listScriptColumns = (opts: Opts = {}) =>
  requestJson<ScriptColumnsResponse>('GET', PATH, undefined, opts);

export const createScriptColumn = (body: ScriptColumnBody) =>
  requestJson<ScriptColumn>('POST', PATH, body);

export const updateScriptColumn = (id: string, body: ScriptColumnBody) =>
  requestJson<ScriptColumn>('PUT', `${PATH}/${seg(id)}`, body);

export const deleteScriptColumn = (id: string) => requestJson<void>('DELETE', `${PATH}/${seg(id)}`);

const ERROR_KEYS: Record<string, MessageKey> = {
  too_many: 'scr.sc.e.too_many',
  unknown_script: 'scr.sc.e.unknown_script',
  repaints: 'scr.sc.e.repaints',
  no_manifest: 'scr.sc.e.no_manifest',
  bad_output: 'scr.sc.e.bad_output',
  bad_inputs: 'scr.sc.e.bad_inputs',
};

/** Text of a failed call: our wording for a known `detail.code`, else the server's message. */
export function scriptErrorText(e: unknown, t: (key: MessageKey) => string): string {
  const detail =
    e instanceof ApiError ? (e.body as { detail?: unknown } | null | undefined)?.detail : null;
  if (detail && typeof detail === 'object') {
    const { code, message } = detail as { code?: unknown; message?: unknown };
    if (typeof code === 'string' && Object.hasOwn(ERROR_KEYS, code)) return t(ERROR_KEYS[code]!);
    if (typeof message === 'string' && message) return message;
  }
  return errorMessage(e);
}

// ------------------------------------------------------------ polling

const PENDING: readonly ScriptColumnStatus[] = ['waiting', 'running', 'stale'];

/** The open dialog keeps asking only while some column is still being worked on. */
export const needsPolling = (columns: readonly ScriptColumn[]): boolean =>
  columns.some((c) => PENDING.includes(c.status));

/** New values arrived between two answers: a column became ready, or was computed again. */
export function hasNewValues(
  prev: readonly ScriptColumn[],
  next: readonly ScriptColumn[],
): boolean {
  const before = new Map(prev.map((c) => [c.id, c]));
  return next.some((c) => {
    const was = before.get(c.id);
    return (
      !!was && c.status === 'ready' && (was.status !== 'ready' || was.computedAt !== c.computedAt)
    );
  });
}

// ------------------------------------------------------------ fields

export const isScriptFieldId = (id: unknown): id is `script:${string}` =>
  typeof id === 'string' && /^script:[A-Za-z0-9_-]{1,64}$/.test(id);

/** Those of `ids` that name a script column the catalog no longer has. */
export function deadScriptIds(ids: readonly string[], fields: readonly FieldDef[]): string[] {
  const known = new Set(fields.map((f) => f.id));
  return ids.filter((id) => isScriptFieldId(id) && !known.has(id));
}

/** Whether a filter reads `fieldId`, or any script field when none is named. */
export function filterUsesScript(filter: Group | null, fieldId?: string): boolean {
  const hit = (id: unknown) => (fieldId ? id === fieldId : isScriptFieldId(id));
  const walk = (g: Group): boolean =>
    g.rules.some((n) => {
      if ('rules' in n) return walk(n);
      if ('formula' in n) return false;
      const { field, value } = n as Rule;
      return (
        hit(field) ||
        (typeof value === 'object' && !Array.isArray(value) && 'field' in value && hit(value.field))
      );
    });
  return !!filter && walk(filter);
}

/** A saved screen whose matches depend on a script column (filter or sort): no alerts. */
export const screenUsesScript = (spec: ScreenSpec): boolean =>
  filterUsesScript(spec.filter) || isScriptFieldId(spec.sort.field);

/** Script fields a filter reads, as field or operand. */
function filterIds(g: Group | null, out: string[]): string[] {
  for (const n of g?.rules ?? []) {
    if ('rules' in n) filterIds(n, out);
    else if (!('formula' in n)) {
      out.push(n.field);
      const v = n.value;
      if (typeof v === 'object' && !Array.isArray(v) && 'field' in v) out.push(v.field);
    }
  }
  return out;
}

/** The used script fields (filter, sort, shown columns) without current values, sorted. */
export function outdatedUsedIds(
  fields: readonly FieldDef[],
  usage: { filter: Group | null; sort: string; columns: readonly string[] },
): string[] {
  const used = new Set([...filterIds(usage.filter, []), usage.sort, ...usage.columns]);
  return fields
    .filter((f) => isScriptFieldId(f.id) && used.has(f.id) && (!f.available || f.stale))
    .map((f) => f.id)
    .sort();
}

/** Where the watcher learns whether the page can be seen. */
export interface VisibilitySource {
  hidden: boolean;
  addEventListener: (type: 'visibilitychange', listener: () => void) => void;
  removeEventListener: (type: 'visibilitychange', listener: () => void) => void;
}

/**
 * Slow poll for `fieldIds` while the page is visible. `onReady` runs once per column that
 * became ready; the watcher ends when none is being worked on. Returns the stop function.
 */
export function watchScriptColumns({
  fieldIds,
  load,
  onReady,
  doc,
  intervalMs = SCRIPT_WATCH_MS,
}: {
  fieldIds: readonly string[];
  load: () => Promise<ScriptColumnsResponse>;
  onReady: () => void;
  doc: VisibilitySource;
  intervalMs?: number;
}): () => void {
  const waiting = new Set(fieldIds);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    doc.removeEventListener('visibilitychange', onVisibility);
  };
  const schedule = () => {
    clearTimeout(timer);
    if (!stopped && !doc.hidden) timer = setTimeout(() => void ask(), intervalMs);
  };
  const ask = async () => {
    try {
      const { columns } = await load();
      if (stopped) return;
      let ready = false;
      for (const id of [...waiting]) {
        const c = columns.find((x) => x.fieldId === id);
        if (c && PENDING.includes(c.status)) continue;
        waiting.delete(id);
        ready ||= c?.status === 'ready';
      }
      if (ready) onReady();
      if (!waiting.size) return stop();
    } catch {
      // Unreachable for now: the next round asks again; the scan shows its own errors.
    }
    schedule();
  };
  const onVisibility = () => schedule();
  if (waiting.size) {
    doc.addEventListener('visibilitychange', onVisibility);
    schedule();
  }
  return stop;
}

// ------------------------------------------------------------ form

export type ScriptBlock = 'repaints' | 'noManifest' | 'noPlot';

export const BLOCK_KEYS: Record<ScriptBlock, MessageKey> = {
  repaints: 'scr.sc.e.repaints',
  noManifest: 'scr.sc.e.no_manifest',
  noPlot: 'scr.sc.noPlot',
};

export interface ScriptChoice {
  id: string;
  name: string;
  /** Null when the script cannot be a column. */
  def: AnyIndicatorDefinition | null;
  outputs: { id: string; title: string }[];
  blocked: ScriptBlock | null;
}

function definitionOf(script: UserScript): AnyIndicatorDefinition | null {
  if (!script.manifest) return null;
  try {
    return definitionFromManifest(parseManifest(script.manifest));
  } catch {
    return null; // shown as "no manifest": the editor explains what is wrong
  }
}

export function scriptChoices(scripts: readonly UserScript[]): ScriptChoice[] {
  return scripts.map((s) => {
    const def = definitionOf(s);
    const outputs = (def?.outputs ?? []).flatMap((o) =>
      o.type === 'plot' ? [{ id: o.id, title: o.title }] : [],
    );
    const blocked: ScriptBlock | null = !def
      ? 'noManifest'
      : def.repaints
        ? 'repaints'
        : outputs.length
          ? null
          : 'noPlot';
    return {
      id: s.id,
      name: s.name,
      def: blocked ? null : def,
      outputs: blocked ? [] : outputs,
      blocked,
    };
  });
}

export interface ScriptForm {
  scriptId: string;
  output: string;
  inputs: InputValueMap;
  name: string;
  /** The user typed the name; it no longer follows the script and output. */
  named: boolean;
}

const defaultName = (choice: ScriptChoice, output: string): string => {
  const title = choice.outputs.find((o) => o.id === output)?.title ?? output;
  return `${choice.name} · ${title}`.slice(0, MAX_SCRIPT_NAME);
};

/** The form after picking a script: first plot output, manifest defaults. */
export function pickScript(form: ScriptForm, choice: ScriptChoice): ScriptForm {
  const output = choice.outputs[0]?.id ?? '';
  return {
    ...form,
    scriptId: choice.id,
    output,
    inputs: choice.def ? coerceInputs(choice.def) : {},
    name: form.named ? form.name : defaultName(choice, output),
  };
}

export function pickOutput(form: ScriptForm, choice: ScriptChoice, output: string): ScriptForm {
  return { ...form, output, name: form.named ? form.name : defaultName(choice, output) };
}

/** A new column starts on the first usable script; an edit on the stored values. */
export function initialForm(
  choices: readonly ScriptChoice[],
  column: ScriptColumn | null,
): ScriptForm {
  const empty: ScriptForm = { scriptId: '', output: '', inputs: {}, name: '', named: false };
  if (!column) {
    const first = choices.find((c) => !c.blocked);
    return first ? pickScript(empty, first) : empty;
  }
  const def = choices.find((c) => c.id === column.scriptId)?.def;
  return {
    scriptId: column.scriptId,
    output: column.output,
    inputs: def ? coerceInputs(def, column.inputs) : column.inputs,
    name: column.name,
    named: true,
  };
}

/** The request body, or null while the form cannot be saved. */
export function formBody(
  form: ScriptForm,
  choices: readonly ScriptChoice[],
): ScriptColumnBody | null {
  const choice = choices.find((c) => c.id === form.scriptId);
  const name = form.name.trim();
  if (!choice?.def || !choice.outputs.some((o) => o.id === form.output)) return null;
  if (!name || name.length > MAX_SCRIPT_NAME) return null;
  return {
    scriptId: choice.id,
    output: form.output,
    inputs: coerceInputs(choice.def, form.inputs),
    name,
  };
}
