import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { translate } from '../i18n';
import type { ImportReport, LocalSymbol } from './api';
import { LocalDataView, type LocalDataViewProps } from './LocalDataSection';
import { EMPTY_FORM } from './model';

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params);

const item: LocalSymbol = {
  symbol: 'LOCAL:ACME',
  name: 'Acme',
  type: 'equity',
  currency: 'USD',
  timezone: 'UTC',
  updatedAt: 0,
  series: [{ interval: '1d', bars: 1250, from: 0, to: 86_400 }],
};

const report: ImportReport = {
  symbol: 'LOCAL:ACME',
  interval: '1d',
  dryRun: true,
  headers: ['Date', 'Close'],
  columns: { time: 'Date', close: 'Close' },
  rows: 252,
  bars: 250,
  duplicates: 1,
  rejected: 25,
  errors: [{ line: 14, message: 'close is not a number' }],
  from: 0,
  to: 86_400,
  sample: [{ t: 0, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }],
};

const view = (over: Partial<LocalDataViewProps> = {}): string =>
  renderToStaticMarkup(
    <LocalDataView
      t={t}
      admin
      items={[item]}
      loadError={null}
      deleting={null}
      form={{ ...EMPTY_FORM, symbol: 'ACME' }}
      fileName="acme.csv"
      fileError={null}
      headers={null}
      outcome={null}
      busy={null}
      onRetry={() => undefined}
      onOpen={() => undefined}
      onDelete={() => undefined}
      onForm={() => undefined}
      onFile={() => undefined}
      onPreview={() => undefined}
      onImport={() => undefined}
      {...over}
    />,
  );

/** The opening tag of the button labelled `label`. */
const button = (html: string, label: string): string =>
  new RegExp(`<button[^>]*>(?=${label}</button>)`).exec(html)?.[0] ?? '';

describe('LocalDataView', () => {
  it('lists symbols with their series', () => {
    const html = view();
    expect(html).toContain('LOCAL:ACME');
    expect(html).toContain('1d: 1,250 bars, 1970-01-01 to 1970-01-02');
    expect(html).toContain('aria-label="Open LOCAL:ACME on the chart"');
    expect(html).toContain('aria-label="Delete LOCAL:ACME"');
  });

  it('names the time-of-day column and offers to pick it', () => {
    const columns = { time: 'Date', clock: 'Hour', close: 'Close' };
    const html = view({
      headers: ['Date', 'Hour', 'Close'],
      outcome: { kind: 'ok', report: { ...report, columns } },
    });
    expect(html).toContain('Time of day: Hour');
    expect(html).toContain('id="loc-col-clock"');
  });

  it('gives other users the list only', () => {
    const html = view({ admin: false });
    expect(html).toContain('Open LOCAL:ACME on the chart');
    expect(html).not.toContain('Delete LOCAL:ACME');
    expect(html).not.toContain('type="file"');
    expect(html).toContain('Only administrators can import or delete data.');
  });

  it('covers loading, empty and failed lists', () => {
    expect(view({ items: null })).toContain('Loading imported data');
    expect(view({ items: [] })).toContain('Nothing imported yet');
    const failed = view({ items: null, loadError: 'boom' });
    expect(failed).toContain('Imported data unavailable: boom');
    expect(failed).not.toContain('Loading imported data');
  });

  it('imports only after a preview of these settings found bars', () => {
    expect(button(view(), 'Preview')).not.toContain('disabled');
    expect(button(view(), 'Import')).toContain('disabled');
    const ok = view({ outcome: { kind: 'ok', report } });
    expect(button(ok, 'Import')).not.toContain('disabled');
    const empty = view({ outcome: { kind: 'ok', report: { ...report, bars: 0 } } });
    expect(button(empty, 'Import')).toContain('disabled');
    const done = view({ outcome: { kind: 'ok', report: { ...report, dryRun: false } } });
    expect(button(done, 'Import')).toContain('disabled');
    expect(button(view({ fileName: null }), 'Preview')).toContain('disabled');
  });

  it('shows the preview, its rejected rows and sample', () => {
    const html = view({ outcome: { kind: 'ok', report } });
    expect(html).toContain('252 rows, 250 bars to import, 1 duplicate, 25 rejected.');
    expect(html).toContain('Read as Time: Date, Close: Close');
    expect(html).toContain('Line 14: close is not a number');
    expect(html).toContain('and 24 more rejected rows');
    expect(html).toContain('<td>1.5</td>');
  });

  it('offers column and date order pickers once the server asked', () => {
    expect(view()).not.toContain('loc-col-close');
    const html = view({
      headers: ['when', 'px'],
      outcome: { kind: 'mapping', message: 'no close column', headers: ['when', 'px'] },
    });
    expect(html).toContain('id="loc-col-close"');
    expect(html).toContain('<option value="px">px</option>');
    expect(html).toContain('id="loc-date-order"');
    expect(html).toContain('id="loc-decimal"');
    expect(html).toContain('<option value="comma">Comma (1.234,5)</option>');
    expect(html).toContain('no close column');
  });

  it('locks the timezone picker while other series would survive the import', () => {
    const picker = (html: string) => /<select id="loc-timezone"[^>]*>/.exec(html)?.[0] ?? '';
    const form = { ...EMPTY_FORM, symbol: 'ACME', timezone: 'Asia/Tokyo' };
    const replacing = view({ form });
    expect(picker(replacing)).not.toContain('disabled');
    expect(replacing).toContain('<option value="Asia/Tokyo" selected="">');
    const adding = view({ form: { ...form, interval: '5m' } });
    expect(picker(adding)).toContain('disabled');
    expect(adding).toContain('<option value="" selected="">Keep stored (UTC)</option>');
    expect(adding).toContain('LOCAL:ACME has other series, so its stored time zone is kept.');
  });

  it('warns before replacing a series and about a bad name', () => {
    expect(view()).toContain('replaces the stored 1d series of LOCAL:ACME (1,250 bars)');
    expect(view({ form: { ...EMPTY_FORM, symbol: 'ACME', interval: '5m' } })).not.toContain(
      'replaces the stored',
    );
    const bad = view({ form: { ...EMPTY_FORM, symbol: 'A B' } });
    expect(bad).toContain('aria-invalid="true"');
    expect(button(bad, 'Preview')).toContain('disabled');
  });
});
