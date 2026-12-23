import { RefreshCw } from 'lucide-react';
import { Setting } from '../dialogs/controls';
import { Reveal } from '../ui/Reveal';
import { BusyIcon, Group, Meter } from './serverUi';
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
    <Group testId="sec-insiders">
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
      <Reveal open={!!s && enabled}>
        {s ? (
          <div className="srv-feature">
            <div className="srv-feature-status">
              <p className="srv-hint" data-testid="sec-insiders-status" aria-live="polite">
                {s.running ? t('srv.secInsidersRunning') : insiderStatusLine(s, t)}
              </p>
              <Meter value={s.swept} max={s.symbols} />
            </div>
            {enabled ? (
              <button
                type="button"
                className="io-btn"
                data-testid="sec-insiders-sweep"
                disabled={busy || s.running || !allowed}
                onClick={onSweep}
              >
                <BusyIcon icon={RefreshCw} busy={s.running} /> {t('srv.secInsidersSweep')}
              </button>
            ) : null}
          </div>
        ) : null}
      </Reveal>
      <Reveal open={!!s?.error}>
        <p className="srv-pad srv-hint srv-warn" role="alert" data-testid="sec-insiders-error">
          {t('srv.secInsidersError', { error: s?.error ?? '' })}
        </p>
      </Reveal>
    </Group>
  );
}
