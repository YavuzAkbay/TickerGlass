import { useEffect, useMemo, useState } from 'react';
import { useStore } from 'zustand';
import type { ChartSession } from '../chart/session';
import { useT } from '../i18n';
import { Popover } from '../ui/Popover';
import { sourceLine, useSeriesSources, type SeriesInfo } from './sources';
import { statsSymbolsIn } from './symbol';
import './statistics.css';

const day = (unix: number): string =>
  new Date(unix * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** What a click on the label opens: the data set, its unit and licence, and that no agency is behind the app. */
export function SourceDetails({ infos }: { infos: SeriesInfo[] }) {
  const t = useT();
  return (
    <div className="stat-card">
      {infos.map(({ symbol, name, source }) => (
        <section key={symbol}>
          <h4>{name}</h4>
          <dl>
            <dt>{t('stats.card.source')}</dt>
            <dd>
              {source.name},{' '}
              <a href={source.datasetUrl} target="_blank" rel="noreferrer">
                {source.dataset}
              </a>
            </dd>
            <dt>{t('stats.card.unit')}</dt>
            <dd>{source.unit}</dd>
            <dt>{t('stats.card.licence')}</dt>
            <dd>
              <a href={source.licenceUrl} target="_blank" rel="noreferrer">
                {source.licence}
              </a>
            </dd>
            {source.fetchedAt !== null ? (
              <>
                <dt>{t('stats.card.fetched')}</dt>
                <dd>{day(source.fetchedAt)}</dd>
              </>
            ) : null}
          </dl>
          {source.note ? <p>{source.note}</p> : null}
          {source.statement ? <p>{source.statement}</p> : null}
        </section>
      ))}
      <p className="stat-card-foot">{t('stats.card.noEndorsement')}</p>
    </div>
  );
}

/**
 * The source of the official statistics on a chart, in its bottom-left corner. There is no
 * setting to hide it: naming the source is a condition of using the data.
 */
export function SourceLabel({ session }: { session: ChartSession }) {
  const t = useT();
  const symbol = useStore(session.view, (s) => s.symbol);
  const compares = useStore(session.compares, (s) => s.items);
  const infos = useSeriesSources((s) => s.infos);
  const [open, setOpen] = useState(false);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const symbols = useMemo(
    () => statsSymbolsIn([symbol, ...compares.map((c) => c.symbol)]),
    [symbol, compares],
  );
  useEffect(() => useSeriesSources.getState().load(symbols), [symbols]);
  // The first load of a series downloads it: ask again for the time of the download.
  useEffect(
    () => session.chart.on('dataLoaded', () => useSeriesSources.getState().load(symbols, true)),
    [session, symbols],
  );

  const line = sourceLine(symbols, infos);
  if (!line) return null;
  const known = symbols.flatMap((s) => infos[s] ?? []);
  return (
    <>
      <button
        ref={setButton}
        type="button"
        className="stat-source"
        data-testid="stat-source"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={t('stats.label.tip')}
        disabled={!known.length}
        onClick={() => setOpen((o) => !o)}
      >
        {line}
      </button>
      <Popover
        anchor={button}
        open={open}
        onClose={() => setOpen(false)}
        placement="top-start"
        ignore={[button]}
        sheet
      >
        <SourceDetails infos={known} />
      </Popover>
    </>
  );
}
