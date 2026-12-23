import { Download } from 'lucide-react';
import { Setting } from '../dialogs/controls';
import type { Translate } from '../symbolInfo/helpers';
import type { SecConfig } from '../api/insiders';
import { fmtPeriod } from '../symbolInfo/holdersModel';
import { Reveal } from '../ui/Reveal';
import { BusyIcon, Group } from './serverUi';

/** The toggle needs a User-Agent (saved or from the environment) before SEC may be called. */
export const canToggleHolders = (cfg: SecConfig | null): boolean => !!cfg && cfg.configured;

/** "30 Sep 2026 · 5,200 filers · 6,100 securities · ingested 2026-12-16", or the empty hint. */
export function holdersStatusLine(h: NonNullable<SecConfig['holders']>, t: Translate): string {
  if (!h.period) return t('srv.secHoldersNone');
  const n = (v: number | null) => (v === null ? '—' : v.toLocaleString('en-US'));
  return t('srv.secHoldersStatus', {
    period: fmtPeriod(h.period),
    filers: n(h.filers),
    securities: n(h.securities),
    at: h.ingestedAt ? h.ingestedAt.slice(0, 10) : '—',
  });
}

/**
 * Config after the ingest POST answered. A started ingest is shown as running at once (the
 * status read may precede the job's flag); `started: false` means one is already running, so
 * the status is taken as the server reports it and polling follows only if it says running.
 */
export function applyIngestAnswer(
  cfg: SecConfig,
  started: boolean,
): { cfg: SecConfig; message: 'srv.secHoldersStarted' | 'srv.secHoldersAlready' } {
  if (!started) return { cfg, message: 'srv.secHoldersAlready' };
  const h = cfg.holders;
  return {
    cfg: h && !h.running ? { ...cfg, holders: { ...h, running: true } } : cfg,
    message: 'srv.secHoldersStarted',
  };
}

export interface SecHoldersProps {
  t: Translate;
  cfg: SecConfig | null;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onIngest: () => void;
}

/** The 13F institutional-holders block of Settings → Server → SEC EDGAR. */
export function SecHoldersView({ t, cfg, busy, onToggle, onIngest }: SecHoldersProps) {
  const h = cfg?.holders;
  const allowed = canToggleHolders(cfg);
  const enabled = h?.enabled === true;
  return (
    <Group testId="sec-holders">
      <Setting
        checked={enabled}
        label={t('srv.secHoldersToggle')}
        hint={
          allowed
            ? t('srv.secHoldersWarn')
            : `${t('srv.secHoldersNeedsUa')} ${t('srv.secHoldersWarn')}`
        }
        disabled={!cfg || !h || busy || (!allowed && !enabled)}
        onChange={onToggle}
      />
      <Reveal open={!!h && (enabled || !!h.period)}>
        {h ? (
          <div className="srv-feature">
            <div className="srv-feature-status">
              <p className="srv-hint" data-testid="sec-holders-status" aria-live="polite">
                {h.running ? t('srv.secHoldersRunning') : holdersStatusLine(h, t)}
              </p>
            </div>
            {enabled ? (
              <button
                type="button"
                className="io-btn"
                data-testid="sec-holders-ingest"
                disabled={busy || h.running || !allowed}
                onClick={onIngest}
              >
                <BusyIcon icon={Download} busy={h.running} /> {t('srv.secHoldersIngest')}
              </button>
            ) : null}
          </div>
        ) : null}
      </Reveal>
      <Reveal open={!!h?.error}>
        <p className="srv-pad srv-hint srv-warn" role="alert" data-testid="sec-holders-error">
          {t('srv.secHoldersError', { error: h?.error ?? '' })}
        </p>
      </Reveal>
    </Group>
  );
}
