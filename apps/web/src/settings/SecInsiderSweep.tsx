import { Loader2 } from 'lucide-react';
import { Setting } from '../dialogs/controls';
import type { Translate } from '../symbolInfo/helpers';
import type { ScreenerInsidersConfig, SecConfig } from '../api/insiders';

/** The toggle needs a User-Agent (saved or from the environment) before SEC may be called. */
export const canToggleInsiders = (cfg: SecConfig | null): boolean => !!cfg && cfg.configured;

/** "1,200 of 3,000 stocks swept · 1,800 pending · last run 2026-12-16", or the empty hint. */
export function insiderStatusLine(s: ScreenerInsidersConfig, t: Translate): string {
  if (!s.lastRunAt && s.swept === 0) return t('srv.secInsidersNone');
  const n = (v: number) => v.toLocaleString('en-US');
  return t('srv.secInsidersStatus', {
    swept: n(s.swept),
    symbols: n(s.symbols),
    pending: n(s.pending),
    at: s.lastRunAt ? s.lastRunAt.slice(0, 10) : '—',
  });
}

/**
 * Config after the sweep POST answered. A started sweep shows as running at once; `started:
 * false` means one is already running (or refused), so the status is taken as reported.
 */
export function applySweepAnswer(
  cfg: SecConfig,
  started: boolean,
): { cfg: SecConfig; message: 'srv.secInsidersStarted' | 'srv.secInsidersAlready' } {
  if (!started) return { cfg, message: 'srv.secInsidersAlready' };
  const s = cfg.screenerInsiders;
  return {
    cfg: s && !s.running ? { ...cfg, screenerInsiders: { ...s, running: true } } : cfg,
    message: 'srv.secInsidersStarted',
  };
}

export interface SecInsiderSweepProps {
  t: Translate;
  cfg: SecConfig | null;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onSweep: () => void;
}

/** The insider screener-fields block of Settings → Server → SEC EDGAR. */
export function SecInsiderSweepView({ t, cfg, busy, onToggle, onSweep }: SecInsiderSweepProps) {
  const s = cfg?.screenerInsiders;
  const allowed = canToggleInsiders(cfg);
  const enabled = s?.enabled === true;
  return (
    <div className="srv-sec-holders" data-testid="sec-insiders">
      <Setting
        checked={enabled}
        label={t('srv.secInsidersToggle')}
        hint={
          allowed
            ? t('srv.secInsidersWarn')
            : `${t('srv.secHoldersNeedsUa')} ${t('srv.secInsidersWarn')}`
        }
        disabled={!cfg || !s || busy || (!allowed && !enabled)}
        onChange={onToggle}
      />
      {s && enabled ? (
        <p className="dlg-note rs-num" data-testid="sec-insiders-status" aria-live="polite">
          {s.running ? (
            <>
              <Loader2 size={12} className="srv-spin srv-inline-icon" aria-hidden="true" />{' '}
              {t('srv.secInsidersRunning')}
            </>
          ) : (
            insiderStatusLine(s, t)
          )}
        </p>
      ) : null}
      {s?.error ? (
        <p className="dlg-note srv-warn" role="alert" data-testid="sec-insiders-error">
          {t('srv.secInsidersError', { error: s.error })}
        </p>
      ) : null}
      {s && enabled ? (
        <div className="srv-actions">
          <button
            type="button"
            className="io-btn"
            data-testid="sec-insiders-sweep"
            disabled={busy || s.running || !allowed}
            onClick={onSweep}
          >
            {t('srv.secInsidersSweep')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
