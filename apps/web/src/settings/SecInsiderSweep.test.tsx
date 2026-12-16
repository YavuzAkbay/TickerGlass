import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ScreenerInsidersConfig, SecConfig } from '../api/insiders';
import { translate } from '../i18n';
import {
  SecInsiderSweepView,
  applySweepAnswer,
  canToggleInsiders,
  insiderStatusLine,
} from './SecInsiderSweep';

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params);

const SI: ScreenerInsidersConfig = {
  enabled: false,
  symbols: 0,
  swept: 0,
  pending: 0,
  lastRunAt: null,
  running: false,
  error: null,
};
const cfg = (
  over: Partial<ScreenerInsidersConfig> = {},
  top: Partial<SecConfig> = {},
): SecConfig => ({
  userAgent: 'Acme ops@acme.example',
  source: 'app',
  configured: true,
  locked: false,
  screenerInsiders: { ...SI, ...over },
  ...top,
});
const view = (c: SecConfig | null, busy = false) =>
  renderToStaticMarkup(
    <SecInsiderSweepView t={t} cfg={c} busy={busy} onToggle={() => {}} onSweep={() => {}} />,
  );

describe('SecInsiderSweepView', () => {
  it('disables the toggle without a User-Agent', () => {
    expect(canToggleInsiders(cfg({}, { configured: false }))).toBe(false);
    const html = view(cfg({}, { configured: false, userAgent: null }));
    expect(html).toContain('Save the contact above first.');
    expect(html).toMatch(/<input[^>]*disabled/);
    expect(html).toContain('10 to 20 minutes');
    expect(view(cfg())).not.toMatch(/<input[^>]*disabled/);
  });

  it('shows status and button only while enabled', () => {
    expect(view(cfg())).not.toContain('sec-insiders-sweep');
    const on = view(
      cfg({
        enabled: true,
        symbols: 3000,
        swept: 1200,
        pending: 1800,
        lastRunAt: '2026-12-16T10:00:00Z',
      }),
    );
    expect(on).toContain('1,200 of 3,000 stocks swept · 1,800 pending · last run 2026-12-16');
    expect(on).toContain('sec-insiders-sweep');
    const running = view(cfg({ enabled: true, running: true }));
    expect(running).toContain('Sweeping insider trades');
    expect(running).toMatch(
      /data-testid="sec-insiders-sweep"[^>]*disabled|disabled[^>]*data-testid="sec-insiders-sweep"/,
    );
  });

  it('shows the error inline', () => {
    expect(view(cfg({ enabled: true, error: 'SEC down' }))).toContain(
      'Last sweep failed: SEC down',
    );
  });

  it('status line and answer handling', () => {
    expect(insiderStatusLine(SI, t)).toBe('Not swept yet');
    const c = cfg({ enabled: true });
    expect(applySweepAnswer(c, true).cfg.screenerInsiders?.running).toBe(true);
    expect(applySweepAnswer(c, true).message).toBe('srv.secInsidersStarted');
    expect(applySweepAnswer(c, false)).toEqual({ cfg: c, message: 'srv.secInsidersAlready' });
  });
});
