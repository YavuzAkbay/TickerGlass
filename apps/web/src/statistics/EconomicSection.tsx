import { ChevronDown, HardDrive, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../api/client';
import { Section } from '../dialogs/controls';
import { useT } from '../i18n';
import { openOnChart } from '../localdata/LocalDataSection';
import { Group, Lead, Meter, Switch } from '../settings/serverUi';
import { ErrorBox } from '../ui/ErrorBox';
import { Reveal } from '../ui/Reveal';
import { confirmDialog } from '../ui/Prompt';
import { Skeleton } from '../ui/Skeleton';
import { toast } from '../ui/Toast';
import {
  clearStatistics,
  getStatistics,
  putAreas,
  type StatsArea,
  type StatsOverview,
} from './api';
import { AreaTerms } from './AreaTerms';
import { filterAreas, firstAreas, formatBytes, withArea } from './model';
import { refreshStatistics } from './refresh';
import './statistics.css';

export interface EconomicViewProps {
  data: StatsOverview;
  query: string;
  busy: boolean;
  error: string | null;
  onQuery: (q: string) => void;
  onToggle: (area: StatsArea, on: boolean) => void;
  onClear: () => void;
  /** Show a series on the chart. */
  onOpen: (symbol: string) => void;
}

/** A country: its switch, and its series behind a button. */
function AreaRow({
  area,
  disabled,
  onToggle,
  onOpen,
}: {
  area: StatsArea;
  disabled: boolean;
  onToggle: (on: boolean) => void;
  onOpen: (symbol: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <li>
      <div className="srv-item stat-area">
        <button
          type="button"
          className="stat-more"
          aria-expanded={open}
          aria-label={t('stats.series.of', { count: area.series.length, name: area.name })}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="stat-code" data-on={area.enabled || undefined} aria-hidden="true">
            {area.code}
          </span>
          <span className="stat-name">{area.name}</span>
          <span className="stat-count">{t('stats.series', { count: area.series.length })}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
        <Switch label={area.name} checked={area.enabled} disabled={disabled} onChange={onToggle} />
      </div>
      <AreaTerms area={area.code} className="srv-hint stat-terms" />
      <Reveal open={open}>
        <ul className="stat-series">
          {area.series.map((s) => (
            <li key={s.symbol}>
              {area.enabled ? (
                <button type="button" title={s.symbol} onClick={() => onOpen(s.symbol)}>
                  {s.name}
                </button>
              ) : (
                <span title={s.symbol}>{s.name}</span>
              )}
            </li>
          ))}
        </ul>
      </Reveal>
    </li>
  );
}

/** The section's content, without its loading (so tests can render it). */
export function EconomicView(p: EconomicViewProps) {
  const t = useT();
  const { areas, sources, storage, canEdit } = p.data;
  const shown = filterAreas(areas, p.query);
  const ticked = areas.filter((a) => a.enabled).length;
  // Picked once: a country switched off here stays in place, so it can be switched on again.
  const [first] = useState(() => firstAreas(areas));
  const [all, setAll] = useState(false);
  const searching = p.query.trim() !== '';
  const listed =
    all || searching ? shown : shown.filter((a) => a.enabled || first.includes(a.code));
  return (
    <Section title={t('stats.title')}>
      <p className="dlg-note">{t('stats.intro')}</p>
      {canEdit ? null : <p className="dlg-note">{t('stats.adminOnly')}</p>}
      {p.error ? (
        <p className="srv-hint srv-warn" role="alert">
          {p.error}
        </p>
      ) : null}

      <Group title={t('stats.countries', { count: ticked })} testId="stats-countries">
        <label className="stat-find">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            className="io-input"
            placeholder={t('stats.find')}
            aria-label={t('stats.find')}
            value={p.query}
            onChange={(e) => p.onQuery(e.target.value)}
          />
        </label>
        <ul className="srv-list">
          {listed.map((a) => (
            <AreaRow
              key={a.code}
              area={a}
              disabled={!canEdit || p.busy}
              onToggle={(on) => p.onToggle(a, on)}
              onOpen={p.onOpen}
            />
          ))}
          {shown.length ? null : <li className="srv-item srv-hint">{t('stats.noMatch')}</li>}
        </ul>
        {!searching && first.length < areas.length ? (
          <button
            type="button"
            className="srv-more"
            aria-expanded={all}
            onClick={() => setAll((v) => !v)}
          >
            {all ? t('stats.countries.fewer') : t('stats.countries.all', { count: areas.length })}
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        ) : null}
      </Group>

      <Group title={t('stats.storage')}>
        <Lead
          icon={HardDrive}
          title={t('stats.storage.size', { size: formatBytes(storage.bytes) })}
          detail={t('stats.storage.detail', { series: storage.series, values: storage.values })}
        >
          {canEdit ? (
            <button
              type="button"
              className="io-btn"
              data-testid="stats-clear"
              disabled={p.busy || storage.values === 0}
              onClick={p.onClear}
            >
              <Trash2 size={14} aria-hidden="true" />
              {t('stats.storage.clear')}
            </button>
          ) : null}
        </Lead>
      </Group>

      <Group title={t('stats.sources')}>
        {sources.map((s) => (
          <div key={s.id} className="srv-meter-row">
            <div className="stat-agency">
              <div className="srv-lead-text">
                <a href={s.url} target="_blank" rel="noreferrer">
                  {s.name}
                </a>
                <a className="stat-licence" href={s.licenceUrl} target="_blank" rel="noreferrer">
                  {s.licence}
                </a>
              </div>
              <span className="stat-count">
                {t('stats.requests', { used: s.usedToday, cap: s.dailyCap })}
              </span>
            </div>
            {s.usedToday > 0 ? <Meter value={s.usedToday} max={s.dailyCap} /> : null}
            {s.lastError ? <span className="srv-hint srv-caution">{s.lastError}</span> : null}
          </div>
        ))}
        <p className="srv-pad srv-hint">{t('stats.card.noEndorsement')}</p>
      </Group>
    </Section>
  );
}

/** Settings → Data source → Economic data: which countries' official statistics this server may download. */
export function EconomicSection({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [data, setData] = useState<StatsOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const load = useCallback(() => {
    getStatistics().then(
      (d) => {
        if (!alive.current) return;
        setData(d);
        setLoadError(null);
      },
      (err) => alive.current && setLoadError(errorMessage(err)),
    );
  }, []);
  useEffect(() => {
    alive.current = true;
    load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  if (loadError) return <ErrorBox message={loadError} retry={load} />;
  if (!data) return <Skeleton />;

  const act = async (run: () => Promise<StatsOverview>, done?: string) => {
    setBusy(true);
    setError(null);
    try {
      const next = await run();
      if (alive.current) setData(next);
      if (done) toast(done, 'success');
      void refreshStatistics();
    } catch (err) {
      if (alive.current) setError(errorMessage(err));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const toggle = async (area: StatsArea, on: boolean) => {
    const stored = area.series.some((s) => s.stored > 0);
    if (
      !on &&
      stored &&
      !(await confirmDialog({
        title: t('stats.off.title', { name: area.name }),
        message: t('stats.off.message'),
        okLabel: t('stats.off.ok'),
      }))
    )
      return;
    await act(() => putAreas(withArea(data.areas, area.code, on)));
  };

  const clear = () =>
    act(async () => {
      await clearStatistics();
      return getStatistics();
    }, t('stats.storage.cleared'));

  return (
    <EconomicView
      data={data}
      query={query}
      busy={busy}
      error={error}
      onQuery={setQuery}
      onToggle={(a, on) => void toggle(a, on)}
      onClear={() => void clear()}
      onOpen={(symbol) => {
        openOnChart(symbol);
        onClose();
      }}
    />
  );
}
