import { DEFAULT_NOTIFY, type AlertLogEntry } from '@tickerglass/alerts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Entry } from './AlertLog';
import { FilingAlertRow } from './FilingAlertsGroup';

const entry = (over: Record<string, unknown>): AlertLogEntry =>
  ({
    id: 1,
    alertId: null,
    alertName: 'AAPL filing',
    symbol: 'AAPL',
    interval: '',
    firedAt: '2026-12-02T10:00:00Z',
    barTime: 0,
    message: 'AAPL filed 8-K · Results of operations',
    values: {},
    delayed: false,
    final: false,
    read: false,
    deliveries: [],
    ...over,
  }) as unknown as AlertLogEntry;

describe('log row', () => {
  it('shows the form, item labels and a safe link for a filing entry', () => {
    const out = renderToStaticMarkup(
      <Entry
        focused={false}
        e={entry({
          kind: 'filing',
          values: {
            form: '8-K',
            group: 'current',
            accession: '1',
            url: 'https://www.sec.gov/idx',
            items: ['2.02', '9.01'],
          },
        })}
      />,
    );
    expect(out).toContain('AAPL · 8-K · Results of operations');
    expect(out).toContain('href="https://www.sec.gov/idx"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain('target="_blank"');
  });

  it('keeps the symbol · interval line for a price alert', () => {
    const out = renderToStaticMarkup(
      <Entry focused={false} e={entry({ kind: 'fired', interval: '5m', values: { x: 1 } })} />,
    );
    expect(out).toContain('AAPL · 5m');
    expect(out).not.toContain('View filing');
  });

  it('drops a non-https link', () => {
    const out = renderToStaticMarkup(
      <Entry
        focused={false}
        e={entry({ kind: 'filing', values: { form: '8-K', url: 'javascript:1', items: [] } })}
      />,
    );
    expect(out).not.toContain('href=');
  });
});

describe('panel row', () => {
  it('lists symbol, groups, active toggle and delete', () => {
    const out = renderToStaticMarkup(
      <FilingAlertRow
        alert={{
          id: '1',
          symbol: 'AAPL',
          groups: ['current', 'periodic'],
          notify: { ...DEFAULT_NOTIFY },
          active: true,
        }}
      />,
    );
    expect(out).toContain('AAPL');
    expect(out).toContain('Periodic, Current');
    expect(out).toContain('checked=""');
    expect(out).toContain('aria-label="Delete AAPL filing alert"');
  });
});
