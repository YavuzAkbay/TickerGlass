/**
 * Screener tools (Standard and Full tiers): the model reads the field catalog and runs a screen
 * on the nightly snapshot. Read-only: nothing is saved and the app never navigates by itself;
 * the validated spec rides on the tool result so the panel can offer "Open in screener".
 *
 * The model sends the screener's own wire contract (`ScreenSpec`). It is checked with the same
 * `validate` the manual rule builder uses, so every problem comes back as words the model can
 * act on, and the server's 422 is passed back too. See docs/design/ai-screener.md.
 */
import { isObj } from '../persist/net';
import { MAX_FORMULA_RULES, parseFormula, type FormulaReason } from '../screener/rules/formula';
import {
  MAX_RULES,
  fieldIndex,
  isFormula,
  isGroup,
  validate,
  type RuleIssue,
} from '../screener/rules/rules';
import { getFields, getLists, getStatus, scan, scanErrorDetail } from '../screener/server/api';
import { DEFAULT_SORT, MAX_SYMBOLS, parseSymbolList } from '../screener/server/spec';
import type {
  FieldDef,
  FormulaRule,
  Group,
  ListInfo,
  Rule,
  ScanRequest,
  ScanRow,
  ScreenSpec,
  Universe,
} from '../screener/server/types';
import { SCREENER_CLASSES } from '../screener/universe/types';
import { useWatchlistStore } from '../watchlist/store';
import { fail, prune, result, type ToolResult } from './toolResult';

/** Rows read back to the model (the screener page shows its own page). */
export const MODEL_ROWS_DEFAULT = 10;
export const MODEL_ROWS_MAX = 25;
/** Fields every read-back row carries besides the ones the screen used. */
const BASE_FIELDS = ['last', 'chg1d', 'mcap'] as const;
const FIELDS_LISTED_MAX = 400;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

// ------------------------------------------------------------ screener_fields

/** One line per field, grouped by category: `id (type, unit) ops: ...; values: ...`. */
export function fieldsReport(
  fields: readonly FieldDef[],
  category?: string,
): { categories: Record<string, string[]>; note?: string } {
  const wanted = category?.trim().toLowerCase();
  const categories: Record<string, string[]> = {};
  let n = 0;
  for (const f of fields) {
    if (!f.available) continue;
    if (wanted && f.category !== wanted) continue;
    if (++n > FIELDS_LISTED_MAX) break;
    const unit = f.unit ? `, ${f.unit}` : '';
    const ops = f.ops.length ? ` ops ${f.ops.join(' ')}` : '';
    const vals = f.enumValues ? ` values ${f.enumValues.join('|')}` : '';
    (categories[f.category] ??= []).push(`${f.id} (${f.type}${unit})${ops}${vals}`);
  }
  const known = [...new Set(fields.map((f) => f.category))];
  return {
    categories,
    ...(wanted && !Object.keys(categories).length
      ? { note: `no fields in "${wanted}"; categories: ${known.join(', ')}` }
      : {}),
  };
}

export async function screenerFieldsTool(args: Record<string, unknown>): Promise<ToolResult> {
  const { fields } = await getFields();
  const report = fieldsReport(fields, str(args.category) || undefined);
  const count = Object.values(report.categories).reduce((a, l) => a + l.length, 0);
  return result(report, `Read ${count} screener fields`, true, 12_000);
}

// ------------------------------------------------------------ validation

/** Ids close to `id` (substring either way, then shared prefix), at most five. */
export function closestFields(id: string, ids: readonly string[]): string[] {
  const q = id.toLowerCase();
  if (!q) return [];
  const rank = (x: string): number => {
    const l = x.toLowerCase();
    if (l === q) return 0;
    if (l.startsWith(q) || q.startsWith(l)) return 1;
    if (l.includes(q) || q.includes(l)) return 2;
    return 9;
  };
  return ids
    .map((x) => ({ x, r: rank(x) }))
    .filter((e) => e.r < 9)
    .sort((a, b) => a.r - b.r || a.x.length - b.x.length)
    .slice(0, 5)
    .map((e) => e.x);
}

/** The node a server-style path (`rules[1].rules[0]`, optionally `.formula`) points at. */
function nodeAt(root: Group, path: string): unknown {
  let node: unknown = root;
  for (const seg of path.replace(/\.formula$/, '').split('.')) {
    const m = /^rules\[(\d+)\]$/.exec(seg);
    if (!m || !isObj(node) || !Array.isArray(node.rules)) return seg === '' ? node : undefined;
    node = node.rules[Number(m[1])];
  }
  return node;
}

const REASONS: Record<FormulaReason, string> = {
  empty: 'is empty',
  char: 'has a character that is not allowed',
  numberLong: 'has a number that is too long',
  unexpected: 'has something unexpected',
  end: 'ends too early',
  close: 'has an unbalanced bracket',
  unknownFn: 'uses an unknown function (abs, min, max, prev only)',
  prevArg: 'prev() takes exactly one field',
  maxArgs: 'passes too many arguments',
  minArgs: 'passes too few arguments',
  unknownField: 'uses an unknown field',
  notNumeric: 'uses a field that is not a number',
  notCrossable: 'uses a field that cannot be used here',
  unavailable: 'uses a field with no data from this provider',
  length: 'is too long',
  depth: 'is nested too deeply',
  nodes: 'is too large',
  minmax: 'nests min / max too deeply',
};

/** One issue in words the model can act on. */
export function describeIssue(
  issue: RuleIssue,
  root: Group,
  index: Map<string, FieldDef>,
  ids: readonly string[],
): string {
  const where = issue.path || 'the filter';
  const node = nodeAt(root, issue.path);
  if (issue.path === '' || !isObj(node))
    return issue.code === 'too_complex'
      ? `${where}: too many rules or groups (at most ${MAX_RULES} rules, one nested level, ${MAX_FORMULA_RULES} formulas)`
      : `${where}: ${issue.code}`;
  if (isFormula<FormulaRule>(node)) {
    const parsed = parseFormula(node.formula, index);
    const why = !parsed.ok
      ? (REASONS[parsed.error.reason] ?? parsed.error.code)
      : issue.code === 'too_complex'
        ? `is one formula too many (at most ${MAX_FORMULA_RULES} formulas per screen)`
        : issue.code;
    const at = !parsed.ok ? ` (character ${parsed.error.offset})` : '';
    const name = !parsed.ok && parsed.error.name ? ` "${parsed.error.name}"` : '';
    const near =
      !parsed.ok && parsed.error.reason === 'unknownField' && parsed.error.name
        ? `; did you mean ${closestFields(parsed.error.name, ids).join(', ') || 'a field from screener_fields'}?`
        : '';
    return `${where}: formula "${node.formula}" ${why}${name}${at}${near}`;
  }
  if (isGroup<Group>(node)) return `${where}: groups nest only one level deep`;
  const rule = node as unknown as Rule;
  const def = index.get(rule.field);
  switch (issue.code) {
    case 'unknown_field':
      return `${where}: unknown field "${str(rule.field)}"; did you mean ${closestFields(str(rule.field), ids).join(', ') || 'a field from screener_fields'}?`;
    case 'field_unavailable':
      return `${where}: "${rule.field}" has no data from the current provider`;
    case 'bad_op':
      return `${where}: op "${rule.op}" is not allowed for "${rule.field}"${def ? ` (allowed: ${def.ops.join(' ')}${def.crossable ? '' : '; no crossing'})` : ''}`;
    case 'bad_value': {
      const hint = def?.enumValues
        ? `one of ${def.enumValues.join(', ')}`
        : def?.type === 'bool'
          ? 'true or false'
          : rule.op === 'between'
            ? '[low, high] with low <= high'
            : rule.op === 'abovePct' || rule.op === 'belowPct'
              ? '{"field": "<same-unit field>", "pct": <number>}'
              : 'a number, or {"field": "<field of the same unit>"}';
      return `${where}: value for "${rule.field}" ${rule.op} must be ${hint}`;
    }
    case 'incomplete':
      return `${where}: rule "${str(rule.field)}" has no value`;
    default:
      return `${where}: ${issue.code}`;
  }
}

/** Structural check of what the model sent: nodes are objects with the right keys. */
function shapeErrors(node: unknown, path: string, out: string[]): void {
  if (!isObj(node)) {
    out.push(`${path || 'filter'}: must be an object`);
    return;
  }
  if ('rules' in node) {
    if (node.op !== 'and' && node.op !== 'or')
      out.push(`${path || 'filter'}: op must be "and" or "or"`);
    if (!Array.isArray(node.rules)) {
      out.push(`${path || 'filter'}: rules must be a list`);
      return;
    }
    node.rules.forEach((c, i) => shapeErrors(c, path ? `${path}.rules[${i}]` : `rules[${i}]`, out));
    return;
  }
  const at = path || 'filter';
  if ('formula' in node) {
    if (typeof node.formula !== 'string') out.push(`${at}: formula must be text`);
    if (typeof node.op !== 'string') out.push(`${at}: op is missing`);
    if (node.value === undefined) out.push(`${at}: value is missing`);
    return;
  }
  if (typeof node.field !== 'string' || !node.field) out.push(`${at}: field is missing`);
  if (typeof node.op !== 'string') out.push(`${at}: op is missing`);
  if (node.value === undefined) out.push(`${at}: value is missing`);
}

export interface BuildEnv {
  fields: readonly FieldDef[];
  watchlists: readonly { id: string; name: string }[];
  lists: readonly ListInfo[];
}

export interface BuiltSpec {
  spec: ScreenSpec | null;
  errors: string[];
  /** Rows to read back. */
  limit: number;
  /** Field ids the filter and sort use (read back with each row). */
  used: string[];
}

function resolveUniverse(raw: unknown, env: BuildEnv, errors: string[]): Universe | null {
  if (raw === undefined || raw === null) return { kind: 'class', cls: 'stocks' };
  if (!isObj(raw)) {
    errors.push('universe must be an object');
    return null;
  }
  switch (raw.kind) {
    case 'class': {
      const cls = str(raw.cls).toLowerCase();
      const hit = SCREENER_CLASSES.find((c) => c === cls);
      if (hit) return { kind: 'class', cls: hit };
      errors.push(`universe.cls must be one of ${SCREENER_CLASSES.join(', ')}`);
      return null;
    }
    case 'list': {
      const id = str(raw.id);
      if (env.lists.some((l) => l.id === id)) return { kind: 'list', id };
      errors.push(
        `universe list "${id}" does not exist; lists: ${env.lists.map((l) => `${l.id} (${l.name})`).join(', ') || 'none'}`,
      );
      return null;
    }
    case 'watchlist': {
      const name = str(raw.name).trim().toLowerCase();
      const hits = env.watchlists.filter((w) => w.name.trim().toLowerCase() === name);
      if (hits.length === 1) return { kind: 'watchlist', id: hits[0]!.id };
      errors.push(
        hits.length > 1
          ? `several watchlists are named "${str(raw.name)}"; ask the user which one`
          : `no watchlist named "${str(raw.name)}"; watchlists: ${env.watchlists.map((w) => w.name).join(', ') || 'none'}`,
      );
      return null;
    }
    case 'symbols': {
      const text = Array.isArray(raw.symbols) ? raw.symbols.map(String).join(' ') : '';
      const symbols = parseSymbolList(text);
      if (!symbols.length) errors.push('universe.symbols needs at least one ticker');
      else if (symbols.length > MAX_SYMBOLS)
        errors.push(`universe.symbols takes at most ${MAX_SYMBOLS} tickers`);
      else return { kind: 'symbols', symbols };
      return null;
    }
    default:
      errors.push('universe.kind must be class, list, watchlist or symbols');
      return null;
  }
}

/** Field ids a filter mentions (rules, and {field} operands), in first-use order. */
function usedFields(node: unknown, out: Set<string>): void {
  if (!isObj(node)) return;
  if (Array.isArray(node.rules)) {
    for (const c of node.rules) usedFields(c, out);
    return;
  }
  if (typeof node.field === 'string') out.add(node.field);
  if (isObj(node.value) && typeof node.value.field === 'string') out.add(node.value.field);
}

/** What the model sent as a checked `ScreenSpec`, or every reason it is not one. Pure. */
export function buildSpec(raw: Record<string, unknown>, env: BuildEnv): BuiltSpec {
  const errors: string[] = [];
  const limitRaw = Number(raw.limit);
  const limit = Number.isFinite(limitRaw)
    ? Math.min(MODEL_ROWS_MAX, Math.max(1, Math.round(limitRaw)))
    : MODEL_ROWS_DEFAULT;

  const universe = resolveUniverse(raw.universe, env, errors);

  let filter: Group | null = null;
  if (raw.filter === undefined || raw.filter === null) {
    errors.push('filter is required: {"op":"and","rules":[...]}');
  } else {
    shapeErrors(raw.filter, '', errors);
    if (!errors.length) {
      const g = raw.filter as unknown as Group;
      if (!g.rules.length) errors.push('filter has no rules');
      else {
        const index = fieldIndex(env.fields);
        const ids = env.fields.map((f) => f.id);
        for (const issue of validate(g, env.fields))
          errors.push(describeIssue(issue, g, index, ids));
        filter = g;
      }
    }
  }

  const index = fieldIndex(env.fields);
  let sort = { ...DEFAULT_SORT };
  if (raw.sort !== undefined && raw.sort !== null) {
    const s = isObj(raw.sort) ? raw.sort : {};
    const def = index.get(str(s.field));
    if (!def) {
      errors.push(
        `sort.field "${str(s.field)}" is not a field; did you mean ${closestFields(str(s.field), [...index.keys()]).join(', ') || 'one from screener_fields'}?`,
      );
    } else if (!def.available) errors.push(`sort.field "${def.id}" has no data from this provider`);
    else if (s.dir !== 'asc' && s.dir !== 'desc') errors.push('sort.dir must be "asc" or "desc"');
    else sort = { field: def.id, dir: s.dir };
  }

  const used = new Set<string>();
  usedFields(filter, used);
  const spec: ScreenSpec | null =
    !errors.length && universe && filter ? { schemaVersion: 1, universe, filter, sort } : null;
  return { spec, errors, limit, used: [...used] };
}

// ------------------------------------------------------------ screener_scan

function rowFor(row: ScanRow, ids: readonly string[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const id of ids) if (id in row.values) values[id] = row.values[id];
  return { symbol: row.symbol, name: row.name, ...values };
}

function universeLabel(u: Universe, env: BuildEnv): string {
  switch (u.kind) {
    case 'class':
      return u.cls;
    case 'list':
      return env.lists.find((l) => l.id === u.id)?.name ?? u.id;
    case 'watchlist':
      return env.watchlists.find((w) => w.id === u.id)?.name ?? 'watchlist';
    default:
      return `${u.symbols.length} symbols`;
  }
}

export async function screenerScanTool(args: Record<string, unknown>): Promise<ToolResult> {
  const status = await getStatus();
  if (status.reason)
    return fail(
      status.reason === 'first_run'
        ? 'the screener has no snapshot yet (the first nightly run has not finished); tell the user to try again later'
        : status.reason === 'disabled'
          ? 'the screener is turned off on this server'
          : 'the screener is not supported by the current market data provider',
      'Screener not available',
    );
  const [{ fields }, lists] = await Promise.all([getFields(), getLists().catch(() => [])]);
  const watchlists = Object.values(useWatchlistStore.getState().lists).map((w) => ({
    id: w.id,
    name: w.name,
  }));
  const env: BuildEnv = { fields, watchlists, lists };
  const built = buildSpec(args, env);
  if (!built.spec)
    return fail(
      `the screen is not valid: ${built.errors.join('; ')}`,
      `Screen rejected (${built.errors.length} problem${built.errors.length === 1 ? '' : 's'})`,
    );

  const index = fieldIndex(fields);
  const show = [...new Set([...built.used, built.spec.sort.field, ...BASE_FIELDS])].filter(
    (id) => index.get(id)?.available,
  );
  const req: ScanRequest = {
    universe: built.spec.universe,
    filter: built.spec.filter,
    sort: built.spec.sort,
    limit: built.limit,
    offset: 0,
    fields: show,
  };
  let res;
  try {
    res = await scan(req);
  } catch (e) {
    const d = scanErrorDetail(e);
    if (d)
      return fail(
        `the server rejected the screen: ${d.message}${d.path ? ` (at ${d.path})` : ''}`,
        'Screen rejected by the server',
      );
    throw e;
  }
  const out = prune({
    matches: res.total,
    shown: res.rows.length,
    universe: universeLabel(built.spec.universe, env),
    snapshotAsOf: res.asOf,
    coverage: res.coverage,
    sortedBy: `${built.spec.sort.field} ${built.spec.sort.dir}`,
    rows: res.rows.map((r) => rowFor(r, show)),
    note:
      res.coverage.withSnapshot < res.coverage.universe
        ? `${res.coverage.universe - res.coverage.withSnapshot} of ${res.coverage.universe} symbols have no snapshot yet and were not screened`
        : undefined,
  });
  const r = result(
    out,
    `Screened ${universeLabel(built.spec.universe, env)}: ${res.total} match${res.total === 1 ? '' : 'es'}`,
    true,
    6000,
  );
  return { ...r, screenerSpec: built.spec };
}
