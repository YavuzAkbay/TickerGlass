import { ChartCandlestick, Database, FileUp, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { errorMessage } from '../api/client';
import { useIsAdmin } from '../auth/access';
import { commands } from '../commands/registry';
import { Row, Section } from '../dialogs/controls';
import { useT, type MessageKey } from '../i18n';
import { useUiStore } from '../store/ui';
import { deleteFlow, importFlow, previewFlow, type ImportOutcome, type Translate } from './actions';
import {
  COLUMN_KEYS,
  listLocalSymbols,
  type ColumnKey,
  type DateOrder,
  type DecimalMark,
  type ImportReport,
  type LocalSymbol,
} from './api';
import {
  EMPTY_FORM,
  IMPORT_INTERVALS,
  MAX_UPLOAD_BYTES,
  formatBarTime,
  importParams,
  keepsTimezone,
  replacedSeries,
  timezones,
  type ImportForm,
} from './model';
import { LOCAL_PREFIX, isLocalSymbol, nameFromFile, toLocalSymbol } from './symbol';
import './localdata.css';

const FIELD_LABEL: Record<ColumnKey, MessageKey> = {
  time: 'local.field.time',
  clock: 'local.field.clock',
  open: 'local.field.open',
  high: 'local.field.high',
  low: 'local.field.low',
  close: 'local.field.close',
  adjClose: 'local.field.adjClose',
  volume: 'local.field.volume',
};

const DATE_ORDERS: [DateOrder, MessageKey][] = [
  ['auto', 'local.dateOrder.auto'],
  ['ymd', 'local.dateOrder.ymd'],
  ['dmy', 'local.dateOrder.dmy'],
  ['mdy', 'local.dateOrder.mdy'],
];

const DECIMAL_MARKS: [DecimalMark, MessageKey][] = [
  ['auto', 'local.decimal.auto'],
  ['dot', 'local.decimal.dot'],
  ['comma', 'local.decimal.comma'],
];

/** Show an imported symbol on the active chart. */
export function openOnChart(symbol: string): void {
  commands.execute('chart.setSymbol', symbol);
  // "Open" means go to the chart, also from a full-window screen (watchlists).
  if (useUiStore.getState().screen !== 'charts') useUiStore.getState().closeScreen();
}

/** The file being imported and what the server last said about it. */
interface Picked {
  file: File;
  /** The file's headers, once the server has read them: the pickers stay once shown. */
  headers: string[] | null;
  /** The last preview or import, tagged with the request it answers. */
  outcome: { key: string; result: ImportOutcome } | null;
}

/** Settings → Data source: imported symbols; admins import and delete. Applies at once. */
export function LocalDataSection({
  beforeOpen,
}: {
  /** Runs before a symbol opens on the chart (closes the dialog). */
  beforeOpen: () => void;
}) {
  const t = useT();
  const admin = useIsAdmin();
  const [items, setItems] = useState<LocalSymbol[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [form, setForm] = useState<ImportForm>(EMPTY_FORM);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);

  const load = () =>
    listLocalSymbols().then(
      (list) => {
        setItems(list);
        setLoadError(null);
      },
      (err: unknown) => setLoadError(errorMessage(err)),
    );

  useEffect(() => {
    void load();
  }, []);

  const symbol = toLocalSymbol(form.symbol);
  const existing = items?.find((i) => i.symbol === symbol);
  const params = importParams(form, existing);
  // Keyed on what the user chose, not on `params`: those also follow the stored symbol, which
  // appears once a new one is imported and must not discard the report of that import.
  const requestKey = JSON.stringify({ ...form, symbol });

  const pick = (file: File) => {
    setFileError(null);
    if (file.size > MAX_UPLOAD_BYTES) {
      setPicked(null);
      setFileError(t('local.error.tooLarge'));
      return;
    }
    setPicked({ file, headers: null, outcome: null });
    // Column, date order and decimal mark choices belong to the previous file.
    setForm((f) => ({
      ...f,
      symbol: f.symbol || nameFromFile(file.name),
      dateOrder: 'auto',
      decimal: 'auto',
      columns: {},
    }));
  };

  const run = async (kind: 'preview' | 'import') => {
    if (!picked || !symbol || busy) return;
    const { file } = picked;
    setBusy(kind);
    const result = await (kind === 'preview' ? previewFlow : importFlow)(t, symbol, file, params);
    setBusy(null);
    if (kind === 'import') await load();
    setPicked((cur) =>
      cur?.file === file
        ? {
            file,
            // Also after a clean preview: a file can map and still be read wrongly.
            headers:
              result.kind === 'mapping'
                ? result.headers
                : result.kind === 'ok'
                  ? result.report.headers
                  : cur.headers,
            outcome: { key: requestKey, result },
          }
        : cur,
    );
  };

  const remove = async (item: LocalSymbol) => {
    setDeleting(item.symbol);
    await deleteFlow(t, item);
    setDeleting(null);
    // Either way: a failed delete may still have changed the server's state.
    await load();
  };

  return (
    <LocalDataView
      t={t}
      admin={admin}
      items={items}
      loadError={loadError}
      deleting={deleting}
      onRetry={() => void load()}
      onOpen={(s) => {
        beforeOpen();
        openOnChart(s);
      }}
      onDelete={(item) => void remove(item)}
      form={form}
      fileName={picked?.file.name ?? null}
      fileError={fileError}
      headers={picked?.headers ?? null}
      // An answer to other settings is stale: nothing is shown for it.
      outcome={picked?.outcome?.key === requestKey ? picked.outcome.result : null}
      busy={busy}
      onForm={(patch) => setForm((f) => ({ ...f, ...patch }))}
      onFile={pick}
      onPreview={() => void run('preview')}
      onImport={() => void run('import')}
    />
  );
}

export interface LocalDataViewProps {
  t: Translate;
  admin: boolean;
  /** null while loading. */
  items: LocalSymbol[] | null;
  loadError: string | null;
  /** Symbol whose delete is under way. */
  deleting: string | null;
  form: ImportForm;
  fileName: string | null;
  fileError: string | null;
  /** The file's headers, once the server has read them. */
  headers: string[] | null;
  /** Answer to the current file and settings, if there is one. */
  outcome: ImportOutcome | null;
  busy: 'preview' | 'import' | null;
  onRetry: () => void;
  onOpen: (symbol: string) => void;
  onDelete: (item: LocalSymbol) => void;
  onForm: (patch: Partial<ImportForm>) => void;
  onFile: (file: File) => void;
  onPreview: () => void;
  onImport: () => void;
}

export function LocalDataView(p: LocalDataViewProps) {
  const { t, items } = p;
  return (
    <>
      <Section title={t('local.title')}>
        <p className="dlg-note">{t('local.intro')}</p>
        {p.loadError ? (
          <div className="loc-error" role="alert">
            <p>{t('local.loadFail', { error: p.loadError })}</p>
            <button type="button" className="io-btn" onClick={p.onRetry}>
              {t('local.retry')}
            </button>
          </div>
        ) : null}
        {!items ? (
          p.loadError ? null : (
            <p className="dlg-note">{t('local.loading')}</p>
          )
        ) : items.length === 0 ? (
          <div className="rs-empty" data-testid="local-empty">
            <Database size={20} />
            <div className="rs-empty-title">{t('local.empty.title')}</div>
            <div className="rs-empty-text">
              {t(p.admin ? 'local.empty.admin' : 'local.empty.user')}
            </div>
          </div>
        ) : (
          <ul className="usr-list" aria-label={t('local.title')}>
            {items.map((item) => (
              <SymbolItem key={item.symbol} {...p} item={item} />
            ))}
          </ul>
        )}
        {p.admin ? null : <p className="dlg-note">{t('local.adminOnly')}</p>}
      </Section>
      {p.admin ? <ImportFields {...p} /> : null}
    </>
  );
}

function SymbolItem({
  t,
  item,
  admin,
  deleting,
  onOpen,
  onDelete,
}: LocalDataViewProps & { item: LocalSymbol }) {
  const open = t('local.openOf', { symbol: item.symbol });
  const remove = t('local.deleteOf', { symbol: item.symbol });
  return (
    <li className="usr-row">
      <div className="usr-main">
        <span className="usr-name">
          {item.symbol}
          <span className="usr-tag">{item.type}</span>
        </span>
        <span className="usr-sub">
          {[item.name, item.currency, item.timezone].filter(Boolean).join(' · ')}
        </span>
        {item.series.map((s) => (
          <span key={s.interval} className="usr-sub loc-series">
            {t('local.series', {
              interval: s.interval,
              bars: s.bars.toLocaleString('en-US'),
              from: formatBarTime(s.from, item.timezone, s.interval),
              to: formatBarTime(s.to, item.timezone, s.interval),
            })}
          </span>
        ))}
      </div>
      <div className="usr-buttons">
        <button
          type="button"
          className="io-btn loc-btn"
          aria-label={open}
          title={open}
          onClick={() => onOpen(item.symbol)}
        >
          <ChartCandlestick size={14} /> {t('local.open')}
        </button>
        {admin ? (
          <button
            type="button"
            className="io-btn loc-btn"
            aria-label={remove}
            title={remove}
            disabled={deleting === item.symbol}
            onClick={() => onDelete(item)}
          >
            <Trash2 size={14} />
          </button>
        ) : null}
      </div>
    </li>
  );
}

function ImportFields(p: LocalDataViewProps) {
  const { t, form, outcome, headers } = p;
  const picker = useRef<HTMLInputElement>(null);
  const symbol = toLocalSymbol(form.symbol);
  const existing = p.items?.find((i) => i.symbol === symbol);
  const replaced = replacedSeries(existing, form.interval);
  const ready = !!p.fileName && !!symbol && !p.busy;
  const report = outcome?.kind === 'ok' ? outcome.report : null;
  // The prefix is shown beside the field; a pasted `LOCAL:NAME` is accepted too.
  const invalid = form.symbol.trim() !== '' && !symbol;
  const zoneKept = keepsTimezone(existing, form.interval);
  const timezone = importParams(form, existing).timezone ?? existing?.timezone ?? 'UTC';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) p.onPreview();
  };

  return (
    <Section title={t('local.import.title')}>
      <form onSubmit={submit}>
        <Row label={t('local.file')}>
          <input
            ref={picker}
            type="file"
            accept=".csv,.tsv,.txt,text/csv,text/plain"
            aria-label={t('local.file')}
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) p.onFile(file);
            }}
          />
          <button
            type="button"
            className="io-btn loc-btn"
            disabled={!!p.busy}
            onClick={() => picker.current?.click()}
          >
            <FileUp size={14} /> {t('local.chooseFile')}
          </button>
          <span className="loc-file">{p.fileName ?? t('local.noFile')}</span>
        </Row>
        {p.fileError ? (
          <p className="usr-error" role="alert">
            {p.fileError}
          </p>
        ) : null}
        <Row label={t('local.symbol')} htmlFor="loc-symbol">
          <span className="loc-prefix" aria-hidden="true">
            {LOCAL_PREFIX}
          </span>
          <input
            id="loc-symbol"
            className="io-input loc-symbol"
            value={form.symbol}
            placeholder="ACME"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={invalid}
            disabled={!!p.busy}
            onChange={(e) => {
              const v = e.target.value.toUpperCase();
              p.onForm({ symbol: isLocalSymbol(v) ? v.slice(LOCAL_PREFIX.length) : v });
            }}
          />
        </Row>
        {invalid ? (
          <p className="usr-error" role="alert">
            {t('local.error.symbol')}
          </p>
        ) : null}
        <Row label={t('local.interval')} htmlFor="loc-interval">
          <select
            id="loc-interval"
            className="io-input dlg-select"
            value={form.interval}
            disabled={!!p.busy}
            onChange={(e) => p.onForm({ interval: e.target.value })}
          >
            {IMPORT_INTERVALS.map((i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </select>
        </Row>
        <Row label={t('local.timezone')} htmlFor="loc-timezone">
          <select
            id="loc-timezone"
            className="io-input dlg-select"
            value={zoneKept ? '' : form.timezone}
            disabled={!!p.busy || zoneKept}
            onChange={(e) => p.onForm({ timezone: e.target.value })}
          >
            <option value="">
              {existing
                ? t('local.timezone.stored', { timezone: existing.timezone })
                : t('local.timezone.default')}
            </option>
            {timezones().map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </Row>
        <p className="dlg-note">
          {zoneKept
            ? t('local.timezone.kept', { symbol: existing!.symbol })
            : t('local.timezone.hint')}
        </p>
        {headers ? (
          <fieldset className="loc-mapping">
            <legend className="dlg-section-head">{t('local.mapping')}</legend>
            {COLUMN_KEYS.map((key) => (
              <Row key={key} label={t(FIELD_LABEL[key])} htmlFor={`loc-col-${key}`}>
                <select
                  id={`loc-col-${key}`}
                  className="io-input dlg-select"
                  value={form.columns[key] ?? ''}
                  disabled={!!p.busy}
                  onChange={(e) =>
                    p.onForm({ columns: { ...form.columns, [key]: e.target.value } })
                  }
                >
                  <option value="">{t('local.mapping.auto')}</option>
                  {[...new Set(headers.filter(Boolean))].map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </Row>
            ))}
            <Row label={t('local.dateOrder')} htmlFor="loc-date-order">
              <select
                id="loc-date-order"
                className="io-input dlg-select"
                value={form.dateOrder}
                disabled={!!p.busy}
                onChange={(e) => p.onForm({ dateOrder: e.target.value as DateOrder })}
              >
                {DATE_ORDERS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {t(label)}
                  </option>
                ))}
              </select>
            </Row>
            <Row label={t('local.decimal')} htmlFor="loc-decimal">
              <select
                id="loc-decimal"
                className="io-input dlg-select"
                value={form.decimal}
                disabled={!!p.busy}
                onChange={(e) => p.onForm({ decimal: e.target.value as DecimalMark })}
              >
                {DECIMAL_MARKS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {t(label)}
                  </option>
                ))}
              </select>
            </Row>
          </fieldset>
        ) : null}
        {replaced ? (
          <p className="loc-warn" role="status">
            {t('local.replaces', {
              interval: replaced.interval,
              bars: replaced.bars.toLocaleString('en-US'),
              symbol: existing!.symbol,
            })}
          </p>
        ) : null}
        {outcome && outcome.kind !== 'ok' ? (
          <p className="usr-error" role="alert" data-testid="local-import-error">
            {outcome.message}
          </p>
        ) : null}
        {report ? <Report t={t} report={report} timezone={timezone} /> : null}
        <div className="usr-actions">
          <button type="submit" className="io-btn" disabled={!ready}>
            {t(p.busy === 'preview' ? 'local.previewing' : 'local.preview')}
          </button>
          <button
            type="button"
            className="io-btn io-btn-primary"
            // Only what was previewed with these settings is imported.
            disabled={!ready || !report?.dryRun || report.bars === 0}
            onClick={p.onImport}
          >
            {t(p.busy === 'import' ? 'local.importing' : 'local.import')}
          </button>
        </div>
      </form>
    </Section>
  );
}

/** What a preview (or the finished import) found in the file. */
function Report({ t, report, timezone }: { t: Translate; report: ImportReport; timezone: string }) {
  const time = (s: number) => formatBarTime(s, timezone, report.interval);
  const columns = Object.entries(report.columns).map(([field, header]) => {
    const label = FIELD_LABEL[field as ColumnKey] as MessageKey | undefined;
    return `${label ? t(label) : field}: ${header}`;
  });
  const hidden = report.rejected - report.errors.length;
  return (
    <div className="loc-report" role="status" data-testid="local-report">
      <p>
        {t(report.dryRun ? 'local.report.preview' : 'local.report.done', {
          rows: report.rows.toLocaleString('en-US'),
          bars: report.bars.toLocaleString('en-US'),
          duplicates: report.duplicates.toLocaleString('en-US'),
          rejected: report.rejected.toLocaleString('en-US'),
        })}
      </p>
      {report.from !== null && report.to !== null ? (
        <p>{t('local.report.range', { from: time(report.from), to: time(report.to) })}</p>
      ) : null}
      {columns.length ? <p>{t('local.report.columns', { columns: columns.join(', ') })}</p> : null}
      {report.errors.length ? (
        <ul className="loc-errors">
          {report.errors.map((e) => (
            <li key={`${e.line}-${e.message}`}>
              {t('local.report.line', { line: e.line, message: e.message })}
            </li>
          ))}
          {hidden > 0 ? <li>{t('local.report.more', { count: hidden })}</li> : null}
        </ul>
      ) : null}
      {report.sample.length ? (
        <div className="loc-sample">
          <table>
            <thead>
              <tr>
                {(['time', 'open', 'high', 'low', 'close', 'volume'] as const).map((key) => (
                  <th key={key} scope="col">
                    {t(FIELD_LABEL[key])}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.sample.map((b) => (
                <tr key={b.t}>
                  <td>{time(b.t)}</td>
                  <td>{b.o}</td>
                  <td>{b.h}</td>
                  <td>{b.l}</td>
                  <td>{b.c}</td>
                  <td>{b.v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
