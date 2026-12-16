import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SecConfig } from '../api/insiders';
import { translate } from '../i18n';
import {
  SecHoldersView,
  applyIngestAnswer,
  canToggleHolders,
  holdersStatusLine,
} from './SecHolders';

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params);

const HOLDERS = {
  enabled: false,
  period: null,
  prevPeriod: null,
  window: null,
  ingestedAt: null,
  filers: null,
  securities: null,
  running: false,
  error: null,
};
const cfg = (over: Partial<SecConfig> = {}, holders = {}): SecConfig => ({
  userAgent: 'Acme ops@acme.example',
  source: 'app',
  configured: true,
  locked: false,
  holders: { ...HOLDERS, ...holders },
  ...over,
});

const view = (c: SecConfig | null, busy = false) =>
  renderToStaticMarkup(
    <SecHoldersView t={t} cfg={c} busy={busy} onToggle={() => {}} onIngest={() => {}} />,
  );

describe('SecHoldersView', () => {
  it('disables the toggle until a User-Agent is configured', () => {
    expect(canToggleHolders(cfg({ configured: false }))).toBe(false);
    const html = view(cfg({ configured: false, userAgent: null }));
    expect(html).toContain('Save the contact above first.');
    expect(html).toMatch(/<input[^>]*disabled/);
    expect(html).toContain('about 200 MB per quarter');
    expect(view(cfg())).not.toMatch(/<input[^>]*disabled/);
  });

  it('shows no ingest button while off, and enabled shows status and button', () => {
    expect(view(cfg())).not.toContain('sec-holders-ingest');
    const on = view(
      cfg(
        {},
        {
          enabled: true,
          period: '2026-09-30',
          filers: 5200,
          securities: 6100,
          ingestedAt: '2026-12-16T10:00:00Z',
        },
      ),
    );
    expect(on).toContain('Sep 30, 2026 · 5,200 filers · 6,100 securities · ingested 2026-12-16');
    expect(on).toContain('sec-holders-ingest');
    expect(on).not.toMatch(/data-testid="sec-holders-ingest"[^>]*disabled/);
  });

  it('shows a spinner and disables ingest while running; shows errors', () => {
    const run = view(cfg({}, { enabled: true, running: true }));
    expect(run).toContain('Ingesting 13F data');
    expect(run).toMatch(
      /data-testid="sec-holders-ingest"[^>]*disabled|disabled=""[^>]*data-testid="sec-holders-ingest"/,
    );
    const err = view(cfg({}, { enabled: true, error: 'SEC unreachable' }));
    expect(err).toContain('Last ingest failed: SEC unreachable');
    expect(err).toContain('role="alert"');
  });

  it('status line without data says so', () => {
    expect(holdersStatusLine(HOLDERS, t)).toBe('No data ingested yet');
  });

  it('renders nothing actionable before the config loads', () => {
    expect(view(null)).toMatch(/<input[^>]*disabled/);
  });
});

describe('applyIngestAnswer', () => {
  it('started: shown as running even if the status read was early', () => {
    const r = applyIngestAnswer(cfg({}, { enabled: true }), true);
    expect(r.cfg.holders?.running).toBe(true);
    expect(r.message).toBe('srv.secHoldersStarted');
  });

  it('not started: keeps what the server says and tells it is already running', () => {
    const idle = cfg({}, { enabled: true, running: false });
    const r = applyIngestAnswer(idle, false);
    expect(r.cfg).toBe(idle);
    expect(r.cfg.holders?.running).toBe(false);
    expect(r.message).toBe('srv.secHoldersAlready');
    expect(applyIngestAnswer(cfg({}, { running: true }), false).cfg.holders?.running).toBe(true);
  });
});
