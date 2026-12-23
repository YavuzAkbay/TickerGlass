import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { UserScript } from '../api/types';
import { FieldPicker, groupFields } from './rules/FieldPicker';
import { scriptIssueKey, staleRule } from './rules/RuleBuilder';
import { suggest } from './rules/formula';
import { fieldLabel, sameDimension, summarize, validate } from './rules/rules';
import { ScriptColumnForm, ScriptColumnsList } from './rules/ScriptColumnsDialog';
import { serverScreenerCsv } from './screenerCsv';
import { parseScreenerPrefs, useScreenerPrefs } from './screenerPrefs';
import { clearScreenerCache, getFields, onFieldsRefresh, refreshFields } from './server/api';
import { scriptColumnDef } from './server/columnDefs';
import { columnSortField, normalizeServerColumns, requestFields } from './server/columns';
import {
  createScriptColumn,
  deadScriptIds,
  filterUsesScript,
  formBody,
  hasNewValues,
  initialForm,
  needsPolling,
  outdatedUsedIds,
  screenUsesScript,
  watchScriptColumns,
  pickOutput,
  scriptChoices,
  scriptErrorText,
  updateScriptColumn,
  type ScriptColumn,
  type ScriptColumnsResponse,
} from './server/scriptColumns';
import type { FieldDef } from './server/types';

// The Inspector's input controls pull in the symbol search, which needs a browser.
vi.mock('../dialogs/SymbolField', () => ({ SymbolField: () => null }));

const field = (id: string, over: Partial<FieldDef> = {}): FieldDef => ({
  id,
  category: 'technical',
  type: 'number',
  unit: null,
  dimension: id,
  ops: ['>', '<', 'between', 'crossesAbove'],
  crossable: true,
  available: true,
  enumValues: null,
  ...over,
});
const script = field('script:c1', {
  category: 'script',
  label: 'My trend',
  dimension: 'script',
});
const FIELDS = [field('rsi14'), field('last', { dimension: 'price' }), script];

const column = (over: Partial<ScriptColumn> = {}): ScriptColumn => ({
  id: 'c1',
  fieldId: 'script:c1',
  scriptId: 's1',
  scriptName: 'Trend',
  output: 'a',
  outputTitle: 'Fast',
  inputs: { len: 30 },
  name: 'My trend',
  status: 'ready',
  error: null,
  computedAt: 1_800_000_000,
  failed: 0,
  covered: 10,
  ...over,
});

const manifest = (over: Record<string, unknown> = {}) => ({
  id: 'user:s1',
  name: 'Trend',
  shortName: 'Trend',
  category: 'movingAverage',
  overlay: true,
  inputs: { len: { kind: 'int', label: 'Length', default: 14, min: 1 } },
  outputs: [{ type: 'plot', id: 'a', title: 'Fast', kind: 'line', color: '#ff0000' }],
  ...over,
});
const userScript = (id: string, m: unknown): UserScript =>
  ({ id, name: id, source: '', manifest: m, apiVersion: 1, revision: 1 }) as UserScript;

afterEach(() => {
  vi.unstubAllGlobals();
  clearScreenerCache();
  useScreenerPrefs.setState({ serverColumns: ['name'] });
});

describe('script columns API', () => {
  it('posts and puts the contract body', async () => {
    const fetch = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const body = { scriptId: 's1', output: 'a', inputs: { len: 3 }, name: 'n' };
    await createScriptColumn(body);
    await updateScriptColumn('c 1', body);
    const calls = fetch.mock.calls as unknown as [string, RequestInit][];
    expect(calls.map(([u, i]) => [u, i.method, i.body])).toEqual([
      ['/api/screener/scripts', 'POST', JSON.stringify(body)],
      ['/api/screener/scripts/c%201', 'PUT', JSON.stringify(body)],
    ]);
  });

  it('words known codes itself and passes other messages on', () => {
    const t = (k: string) => k;
    const err = (detail: unknown) => new ApiError('x', 422, { detail });
    expect(scriptErrorText(err({ code: 'repaints', message: 'm' }), t)).toBe('scr.sc.e.repaints');
    expect(scriptErrorText(err({ code: 'other', message: 'from server' }), t)).toBe('from server');
  });

  it('re-reads the field catalog after refreshFields', async () => {
    const fetch = vi.fn(async () => new Response('{"version":1,"fields":[]}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const listener = vi.fn();
    const off = onFieldsRefresh(listener);
    await getFields();
    await getFields();
    refreshFields();
    await getFields();
    off();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('polling', () => {
  it('goes on only while a column is being worked on', () => {
    for (const status of ['waiting', 'running', 'stale'] as const)
      expect(needsPolling([column({ status })])).toBe(true);
    expect(needsPolling([column(), column({ status: 'error' })])).toBe(false);
    expect(needsPolling([])).toBe(false);
  });

  it('notices new values, not the first answer', () => {
    expect(hasNewValues([], [column()])).toBe(false);
    expect(hasNewValues([column({ status: 'running' })], [column()])).toBe(true);
    expect(hasNewValues([column()], [column({ computedAt: 2 })])).toBe(true);
    expect(hasNewValues([column()], [column()])).toBe(false);
  });
});

describe('the page watcher', () => {
  const fields = [
    { ...script, stale: true },
    field('script:c2', { category: 'script', available: false }),
    field('script:c3', { category: 'script', stale: false }),
  ];

  it('watches only used columns that are not up to date', () => {
    const filter = {
      op: 'and' as const,
      rules: [{ field: 'last', op: '>' as const, value: { field: 'script:c1' } }],
    };
    const used = { filter, sort: 'script:c2', columns: ['script:c3'] };
    expect(outdatedUsedIds(fields, used)).toEqual(['script:c1', 'script:c2']);
    expect(outdatedUsedIds(fields, { filter: null, sort: 'last', columns: [] })).toEqual([]);
    expect(screenUsesScript({ filter: null, sort: { field: 'script:c1' } } as never)).toBe(true);
    expect(
      staleRule(
        { field: 'last', value: { field: 'script:c1' } },
        new Map([['script:c1', fields[0]!]]),
      ),
    ).toBe(true);
  });

  const page = () => {
    let listener = () => {};
    return {
      hidden: false,
      addEventListener: (_: string, l: () => void) => (listener = l),
      removeEventListener: vi.fn(),
      show(visible: boolean) {
        this.hidden = !visible;
        listener();
      },
    };
  };
  const answer = (status: ScriptColumn['status']) => async () => ({
    columns: [column({ status })],
    max: 5,
    serviceOnline: true,
  });

  it('pauses while hidden, reports ready once and ends', async () => {
    vi.useFakeTimers();
    const doc = page();
    const load = vi
      .fn(answer('ready'))
      .mockImplementationOnce(answer('running'))
      .mockImplementationOnce(async () => Promise.reject(new Error('down')));
    const onReady = vi.fn();
    watchScriptColumns({ fieldIds: ['script:c1'], load, onReady, doc, intervalMs: 30 });
    await vi.advanceTimersByTimeAsync(30);
    doc.show(false);
    await vi.advanceTimersByTimeAsync(300);
    expect(load).toHaveBeenCalledTimes(1);
    doc.show(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(load).toHaveBeenCalledTimes(3);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(doc.removeEventListener).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('ends on an error without a rescan, and when stopped', async () => {
    vi.useFakeTimers();
    const onReady = vi.fn();
    const load = vi.fn(answer('error'));
    watchScriptColumns({ fieldIds: ['script:c1'], load, onReady, doc: page(), intervalMs: 30 });
    await vi.advanceTimersByTimeAsync(300);
    expect(load).toHaveBeenCalledTimes(1);
    const other = vi.fn(answer('running'));
    watchScriptColumns({
      fieldIds: ['script:c1'],
      load: other,
      onReady,
      doc: page(),
      intervalMs: 30,
    })();
    await vi.advanceTimersByTimeAsync(300);
    expect(other).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('script fields', () => {
  it('groups them and names them by their label', () => {
    expect(groupFields(FIELDS).map(([c]) => c)).toEqual(['technical', 'script']);
    const html = renderToStaticMarkup(
      <FieldPicker fields={FIELDS} value="rsi14" onChange={() => {}} onManageScripts={() => {}} />,
    );
    expect(html).toContain('label="Scripts"');
    expect(html).toContain('>My trend</option>');
    expect(html).toContain('data-testid="rb-scripts"');
    expect(html).toContain('aria-label="Manage…"');
    expect(html).not.toContain('>Manage…</option>');
    const none = renderToStaticMarkup(
      <FieldPicker
        fields={[field('rsi14')]}
        value="rsi14"
        onChange={() => {}}
        onManageScripts={() => {}}
      />,
    );
    expect(none).toContain('Add script column…');
  });

  it('compares with any number field, in both directions', () => {
    const price = field('last', { dimension: 'price' });
    const fixed = field('mcap', { type: 'money', crossable: false });
    const date = field('nextEarnings', { type: 'date' });
    const other = field('script:c2', { category: 'script', dimension: 'script' });
    const all = [price, fixed, date, script, other];
    const ids = (def: FieldDef, op: '>' | 'crossesAbove' | 'abovePct') =>
      sameDimension(all, def, op).map((f) => f.id);
    expect(ids(script, '>')).toEqual(['last', 'mcap', 'script:c2']);
    expect(ids(script, 'crossesAbove')).toEqual(['last', 'script:c2']);
    for (const op of ['>', 'crossesAbove', 'abovePct'] as const)
      expect(ids(price, op)).toEqual(['script:c1', 'script:c2']);
    expect(ids(date, '>')).toEqual([]);
  });

  it('accepts a script operand, and names it in the summary', () => {
    const filter = {
      op: 'and' as const,
      rules: [
        { field: 'script:c1', op: '>' as const, value: { field: 'rsi14' } },
        { field: 'last', op: '>' as const, value: { field: 'script:c1' } },
      ],
    };
    expect(validate(filter, FIELDS)).toEqual([]);
    expect(summarize(filter, FIELDS)).toContain('> My trend');
  });

  it('blocks a rule whose operand is deleted or has no values', () => {
    const rule = (id: string) => ({
      op: 'and' as const,
      rules: [{ field: 'last', op: '>' as const, value: { field: id } }],
    });
    expect(validate(rule('script:gone'), FIELDS)[0]?.code).toBe('unknown_field');
    const empty = FIELDS.map((f) => (f.id === 'script:c1' ? { ...f, available: false } : f));
    expect(validate(rule('script:c1'), empty)[0]?.code).toBe('field_unavailable');
    // The same test the delete warning and the alert bell use.
    expect(filterUsesScript(rule('script:c1'), 'script:c1')).toBe(true);
  });

  it('is not suggested inside formulas', () => {
    expect(suggest('scr', 3, FIELDS)).toEqual([]);
  });

  it('says why a rule on a dead or empty column cannot run', () => {
    const index = new Map([['script:c1', { ...script, available: false }]]);
    expect(scriptIssueKey({ field: 'script:gone', value: 1 }, index, 'unknown_field')).toBe(
      'scr.sc.deletedRule',
    );
    expect(
      scriptIssueKey({ field: 'rsi14', value: { field: 'script:gone' } }, index, 'unknown_field'),
    ).toBe('scr.sc.deletedRule');
    expect(scriptIssueKey({ field: 'script:c1', value: 1 }, index, 'field_unavailable')).toBe(
      'scr.sc.noValues',
    );
    expect(scriptIssueKey({ field: 'nope', value: 1 }, index, 'unknown_field')).toBeNull();
    expect(fieldLabel('script:gone')).toBe('Deleted script column');
  });

  it('is a sortable, requested and exported column', () => {
    expect(columnSortField('script:c1')).toBe('script:c1');
    expect(requestFields(['script:c1'], 'last')).toContain('script:c1');
    const def = scriptColumnDef('script:c1', 'My trend');
    const row = { values: { 'script:c1': 12.345678 } } as never;
    expect(def.align).toBe('right');
    expect(def.render({ row } as never).text).toBe('12.3457');
    expect(def.render({} as never).text).toBe('—');
    const csv = serverScreenerCsv(
      [{ symbol: 'A', values: { 'script:c1': 2 } } as never],
      ['script:c1'],
      { 'script:c1': 'My trend' },
    );
    expect(csv).toBe('Symbol,My trend\nA,2');
  });

  it('finds where a filter reads it', () => {
    const filter = {
      op: 'and' as const,
      rules: [
        {
          op: 'or' as const,
          rules: [{ field: 'last', op: '>' as const, value: { field: 'script:c1' } }],
        },
      ],
    };
    expect(filterUsesScript(filter)).toBe(true);
    expect(filterUsesScript(filter, 'script:c2')).toBe(false);
    expect(filterUsesScript(null)).toBe(false);
  });
});

describe('stored columns', () => {
  it('keeps well-formed script ids and drops deleted ones', () => {
    expect(normalizeServerColumns(['script:a', 'script:', 'name', 'script:a'])).toEqual([
      'name',
      'script:a',
    ]);
    expect(parseScreenerPrefs({ serverColumns: ['script:c1'] }).serverColumns).toEqual([
      'script:c1',
    ]);
    expect(deadScriptIds(['name', 'script:c1', 'script:gone'], FIELDS)).toEqual(['script:gone']);
    const s = useScreenerPrefs.getState();
    s.toggleScriptColumn('script:c1');
    s.toggleServerColumn('last');
    expect(useScreenerPrefs.getState().serverColumns).toEqual(['name', 'last', 'script:c1']);
    s.dropServerColumns(['script:c1']);
    expect(useScreenerPrefs.getState().serverColumns).toEqual(['name', 'last']);
  });
});

describe('form', () => {
  const choices = scriptChoices([
    userScript('s1', manifest()),
    userScript('s2', manifest({ repaints: true })),
    userScript('s3', null),
  ]);

  it('lists why a script cannot be a column', () => {
    expect(choices.map((c) => c.blocked)).toEqual([null, 'repaints', 'noManifest']);
  });

  it('starts from manifest defaults and a name from script and output', () => {
    const form = initialForm(choices, null);
    expect(form).toMatchObject({
      scriptId: 's1',
      output: 'a',
      inputs: { len: 14 },
      name: 's1 · Fast',
    });
    expect(pickOutput({ ...form, name: 'x', named: true }, choices[0]!, 'a').name).toBe('x');
    expect(formBody(form, choices)).toEqual({
      scriptId: 's1',
      output: 'a',
      inputs: { len: 14 },
      name: 's1 · Fast',
    });
    expect(formBody({ ...form, name: '  ' }, choices)).toBeNull();
    expect(formBody({ ...form, scriptId: 's2' }, choices)).toBeNull();
    expect(initialForm(choices, column()).inputs).toEqual({ len: 30 });
  });

  it('renders disabled scripts with the reason', () => {
    const html = renderToStaticMarkup(
      <ScriptColumnForm
        choices={choices}
        column={null}
        onSave={async () => {}}
        onCancel={() => {}}
      />,
    );
    expect(html).toContain('s2 (Repainting scripts cannot be columns)');
    expect(html).toContain('Length');
    expect(html).toContain('value="14"');
  });
});

describe('list states', () => {
  const usable = scriptChoices([userScript('s1', manifest())]);
  const render = (
    data: ScriptColumnsResponse | null,
    over: { error?: string; choices?: ReturnType<typeof scriptChoices> } = {},
  ) =>
    renderToStaticMarkup(
      <ScriptColumnsList
        data={data}
        error={over.error ?? null}
        choices={over.choices ?? usable}
        onRetry={() => {}}
        onAdd={() => {}}
        onEdit={() => {}}
        onDelete={() => {}}
        onOpenEditor={() => {}}
        onClose={() => {}}
      />,
    );
  const answer = (columns: ScriptColumn[], online = true) => ({
    columns,
    max: 5,
    serviceOnline: online,
  });

  it('loading, failed and empty', () => {
    expect(render(null)).toContain('Loading…');
    expect(render(null, { error: 'boom' })).toContain('Try again');
    expect(render(answer([]))).toContain('No script columns yet.');
    expect(render(answer([]), { choices: [] })).toContain('Open script editor');
  });

  it('gives the reasons and turns Add off when no script can be a column', () => {
    const html = render(answer([]), {
      choices: scriptChoices([userScript('rp', manifest({ repaints: true }))]),
    });
    expect(html).toContain('rp: Repainting scripts cannot be columns');
    expect(html).toContain('Open script editor');
    expect(html).toMatch(/disabled="">Add column/);
  });

  it('shows status in words, time, failures and errors', () => {
    const html = render(
      answer([
        column({ failed: 3 }),
        column({ id: 'c2', status: 'error', error: 'script was deleted' }),
      ]),
    );
    for (const text of ['Ready', 'Updated ', '3 symbols failed', 'Failed', 'script was deleted'])
      expect(html).toContain(text);
  });

  it('says it waits for the service, and why Add is off', () => {
    expect(render(answer([column({ status: 'waiting' })], false))).toContain(
      'Waiting for the alerts service',
    );
    const full = render(answer([1, 2, 3, 4, 5].map((n) => column({ id: `c${n}` }))));
    expect(full).toContain('You can have at most 5 script columns.');
    expect(full).toMatch(/disabled="">Add column/);
  });
});
