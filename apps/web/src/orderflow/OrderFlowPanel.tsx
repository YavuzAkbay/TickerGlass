/** The "Order book" section: book and recent trades of the chart symbol. */
import { AlignRight, BookOpen, PlugZap, Unplug } from 'lucide-react';
import { IconButton } from '../ui/IconButton';
import { useDepthPrefs } from './depthPrefs';
import { useReplayStore } from '../replay/store';
import { useState, type ReactNode } from 'react';
import { useIsAdmin } from '../auth/access';
import { isBreadthSymbol } from '../breadth/symbol';
import { useT } from '../i18n';
import { isLocalSymbol } from '../localdata/symbol';
import { isStatsSymbol } from '../statistics/symbol';
import { resolveTimezone } from '../sidebar/format';
import { useChartView } from '../store/chartView';
import { useUiStore } from '../store/ui';
import { FilterMenu } from '../ui/FilterMenu';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Skeleton } from '../ui/Skeleton';
import { useWidth } from '../ui/useWidth';
import type { BookFrame, ErrorFrame, FlowChannel, StatusFrame } from './api';
import { convertedFrom, droppedVenues, fmtPrice, fmtSize, fmtSpread, sizeChoices } from './format';
import { useOrderFlow, type FlowState } from './hooks';
import { Ladder } from './Ladder';
import { useFlowPrefs, type FlowView } from './store';
import { getFlowStream } from './stream';
import { Tape } from './Tape';
import { VenueMenu } from './VenueMenu';
import '../ui/section.css';
import './orderflow.css';

/** Book and trades sit side by side from this panel width. */
export const SPLIT_WIDTH = 640;
/** Height of a ladder row, and of what else the ladder draws (orderflow.css). */
const ROW_PX = 20;
const LADDER_CHROME_PX = 24 + 26;
const FALLBACK_ROWS = 12;

const CHANNELS: readonly FlowChannel[] = ['book', 'trades'];

/** Symbols no exchange or stock source can ever serve: expressions and made-up series. */
export function hasNoOrderFlow(symbol: string): boolean {
  return (
    isLocalSymbol(symbol) ||
    isBreadthSymbol(symbol) ||
    isStatsSymbol(symbol) ||
    !/^[A-Z0-9.\-=^]{1,32}$/i.test(symbol)
  );
}

/** Rows a side that fit `height`. */
export function ladderRows(height: number): number {
  if (height <= 0) return FALLBACK_ROWS;
  return Math.max(5, Math.min(100, Math.floor((height - LADDER_CHROME_PX) / 2 / ROW_PX)));
}

function useHeight(): [(el: HTMLElement | null) => void, number] {
  const [height, setHeight] = useState(0);
  const [ref] = useState(() => {
    let observer: ResizeObserver | null = null;
    return (el: HTMLElement | null) => {
      observer?.disconnect();
      observer = null;
      if (!el || typeof ResizeObserver === 'undefined') return;
      observer = new ResizeObserver(() => setHeight(el.clientHeight));
      observer.observe(el);
      setHeight(el.clientHeight);
    };
  });
  return [ref, height];
}

const openLevel2 = () =>
  useUiStore.getState().openDialog('settings', { tab: 'dataSource', section: 'level2' });

function Headline({ book, names }: { book: BookFrame; names: ReadonlyMap<string, string> }) {
  const t = useT();
  const { bid, ask } = book.best;
  const imbalance = book.imbalance === null ? null : Math.round(book.imbalance * 100);
  const cell = (kind: 'bid' | 'ask') => {
    const q = kind === 'bid' ? bid : ask;
    return (
      <div className={`of-best of-${kind}`} data-testid={`of-best-${kind}`}>
        <dt>{t(kind === 'bid' ? 'of.best.bid' : 'of.best.ask')}</dt>
        <dd>{q ? fmtPrice(q.price) : '—'}</dd>
        <dd className="of-sub">
          {q ? `${fmtSize(q.size)} · ${names.get(q.venue) ?? q.venue}` : ' '}
        </dd>
      </div>
    );
  };
  return (
    <div className="of-headline">
      <dl className="of-bests">
        {cell('bid')}
        {cell('ask')}
      </dl>
      <div className="of-stats">
        <span data-testid="of-spread">
          {book.spread
            ? t('of.spread', {
                value: fmtSpread(book.spread.value),
                venue: names.get(book.spread.venue) ?? book.spread.venue,
              })
            : t('of.spread.none')}
        </span>
        <span data-testid="of-imbalance">
          {imbalance === null
            ? ''
            : imbalance === 0
              ? t('of.imbalance.even')
              : t(imbalance > 0 ? 'of.imbalance.bids' : 'of.imbalance.asks', {
                  pct: Math.abs(imbalance),
                })}
        </span>
      </div>
      <div className="of-balance" aria-hidden="true">
        <i style={{ width: `${50 + (imbalance ?? 0) / 2}%` }} />
      </div>
    </div>
  );
}

/** Lines about what the totals leave out or change. */
function Notes({
  status,
  quote,
  partial,
}: {
  status: StatusFrame;
  quote: string;
  partial: boolean;
}) {
  const t = useT();
  const gone = status.kind === 'crypto' ? droppedVenues(status.venues) : null;
  const from = convertedFrom(status);
  const several =
    status.kind === 'crypto' && status.venues.filter((v) => v.state === 'live').length > 1;
  return (
    <div className="of-notes">
      {/* Always present, so a screen reader hears an exchange drop out. */}
      <div role="status">
        {gone ? (
          <p className="of-note of-warn" data-testid="of-dropped">
            {t(
              gone.how === 'offline'
                ? gone.count === 1
                  ? 'of.dropped.offline'
                  : 'of.dropped.offlineMany'
                : gone.count === 1
                  ? 'of.dropped.unavailable'
                  : 'of.dropped.unavailableMany',
              { names: gone.names, live: gone.live, total: gone.total },
            )}
          </p>
        ) : null}
      </div>
      {from ? (
        <p className="of-note" data-testid="of-converted">
          {t('of.converted', { from, quote })}
        </p>
      ) : null}
      {/* Not only while they overlap: a line that comes and goes would move the panel. */}
      {several ? (
        <p className="of-note" data-testid="of-overlap">
          {t('of.overlap')}
        </p>
      ) : null}
      {partial ? (
        <p className="of-note" data-testid="of-partial">
          {t('of.partial')}
        </p>
      ) : null}
    </div>
  );
}

/** A refusal in plain words. */
export function errorText(error: ErrorFrame, t: ReturnType<typeof useT>): string {
  switch (error.code) {
    case 'too_many_active':
      return t('of.limit.server');
    case 'too_many_user_symbols':
      return t('of.limit.user');
    case 'slow_down':
      return t('of.limit.slow');
    case 'limit':
      return t('of.limit.tab');
    default:
      // `too_many_symbols` says which limit: the server's, or the stock source's.
      return error.message;
  }
}

/** A stock source that stopped, or whose reason asks for something to be changed. */
export function needsSettings(status: StatusFrame): boolean {
  return status.venues.some(
    (v) => v.state === 'unavailable' || /\b(check|turn on|settings)\b/i.test(v.reason ?? ''),
  );
}

/** The states in which there is nothing to show, or null when there is data. */
function Blocked({ symbol, flow, admin }: { symbol: string; flow: FlowState; admin: boolean }) {
  const t = useT();
  const { connection, status, error } = flow;
  const settings = { label: t('of.venues.choose'), onClick: openLevel2 };
  const box = (testId: string, title: string, text?: string, icon = BookOpen) => (
    <PanelEmpty icon={icon} testId={testId} title={title} text={text} />
  );
  if (error?.code === 'too_many_sockets')
    return box('of-sockets', t('of.error.title'), t('of.limit.sockets'), Unplug);
  if (connection === 'down')
    return box('of-disconnected', t('of.down.title'), t('of.down.text'), Unplug);
  if (error && !status)
    return (
      <PanelEmpty
        icon={Unplug}
        testId="of-error"
        title={t('of.error.title')}
        text={errorText(error, t)}
        action={{ label: t('nav.retry'), onClick: () => getFlowStream().refresh() }}
      />
    );
  if (!status) return <Skeleton />;
  if (status.kind === 'none') {
    if (status.reason === 'no_source')
      return (
        <PanelEmpty
          icon={PlugZap}
          testId="of-no-source"
          title={t('of.nosource.title')}
          text={t(admin ? 'of.nosource.text' : 'of.nosource.user')}
          {...(admin
            ? {
                action: {
                  label: t('of.nosource.connect'),
                  onClick: openLevel2,
                  testId: 'of-connect',
                },
              }
            : {})}
        />
      );
    if (status.reason === 'not_shared')
      return box('of-not-shared', t('of.notshared.title'), t('of.notshared.text'), PlugZap);
    return box('of-unsupported', t('of.unsupported.title'), t('of.unsupported.text', { symbol }));
  }
  if (status.venues.length && status.venues.every((v) => v.state === 'off'))
    return (
      <PanelEmpty
        icon={Unplug}
        testId="of-all-off"
        title={t('of.alloff.title')}
        text={t(admin ? 'of.alloff.text' : 'of.alloff.user')}
        {...(admin ? { action: settings } : {})}
      />
    );
  return null;
}

export function OrderFlowPanel() {
  const t = useT();
  const admin = useIsAdmin();
  const symbol = useChartView((s) => s.symbol).toUpperCase();
  const view = useFlowPrefs((s) => s.view);
  const onChart = useDepthPrefs((s) => s.onChart);
  const timeSetting = useChartView((s) => s.timezone);
  const step = useFlowPrefs((s) => s.steps[symbol] ?? null);
  const minSize = useFlowPrefs((s) => s.minSizes[symbol] ?? 0);
  const [widthRef, width] = useWidth();
  const [heightRef, height] = useHeight();
  const split = width >= SPLIT_WIDTH;
  const rows = ladderRows(height);
  const replay = useReplayStore((s) => s.status !== 'off');
  const never = hasNoOrderFlow(symbol);
  // Asked in fives, so a resize does not resubscribe on every row.
  const flow = useOrderFlow(
    never || replay ? null : symbol,
    CHANNELS,
    step,
    Math.ceil(rows / 5) * 5,
  );
  const { status, book, trades } = flow;

  const names = new Map(status?.venues.map((v) => [v.id, v.name]));
  const base = symbol.split('-')[0] ?? symbol;
  const quote = symbol.split('-')[1] ?? 'USD';
  const price = book?.mid ?? trades[0]?.trade[1] ?? null;

  let body: ReactNode;
  if (replay)
    body = (
      <PanelEmpty
        icon={BookOpen}
        testId="of-replay"
        title={t('of.replay.title')}
        text={t('of.replay.text')}
      />
    );
  else if (never)
    body = (
      <PanelEmpty
        icon={BookOpen}
        testId="of-unsupported"
        title={t('of.unsupported.title')}
        text={t('of.unsupported.text', { symbol })}
      />
    );
  else {
    const blocked =
      !status ||
      status.kind === 'none' ||
      flow.connection === 'down' ||
      status.venues.every((v) => v.state === 'off');
    if (blocked) body = <Blocked symbol={symbol} flow={flow} admin={admin} />;
    else {
      const showBook = split || view === 'book';
      const showTape = split || view === 'trades';
      const noneLive = !status.venues.some((v) => v.state === 'live');
      const waiting = status.venues.some((v) => v.state === 'connecting');
      const partial =
        !!book && [...book.asks.slice(0, rows), ...book.bids.slice(0, rows)].some((r) => !r[3]);
      const reason = status.venues.find((v) => v.reason)?.reason;
      const stepLabel = book ? String(step ?? book.step) : '';
      const sizes = sizeChoices(price, minSize);
      body = (
        <>
          <div className="of-bar-row">
            {split ? (
              <span className="of-title">{t('of.view.both')}</span>
            ) : (
              <div className="sx-seg" role="group" aria-label={t('of.view')}>
                {(['book', 'trades'] as FlowView[]).map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={view === v}
                    data-testid={`of-view-${v}`}
                    onClick={() => useFlowPrefs.getState().setView(v)}
                  >
                    {t(v === 'book' ? 'of.view.book' : 'of.view.trades')}
                  </button>
                ))}
              </div>
            )}
            <span className="sx-spacer" />
            {showBook && status.capabilities.depth && book ? (
              <FilterMenu
                label={stepLabel}
                title={t('of.group')}
                testId="of-step"
                active={step !== null}
                placement="bottom-end"
                groups={[
                  {
                    id: 'step',
                    label: t('of.group'),
                    options: [
                      { value: 'auto', label: t('of.group.auto') },
                      ...book.steps.map((s) => ({ value: String(s), label: String(s) })),
                    ],
                    selected: [step === null ? 'auto' : String(step)],
                    onChange: ([v]) =>
                      useFlowPrefs.getState().setStep(symbol, v === 'auto' ? null : Number(v)),
                  },
                ]}
              />
            ) : null}
            {showTape && status.capabilities.trades ? (
              <FilterMenu
                label={minSize ? `≥ ${fmtSize(minSize)}` : t('of.min.short')}
                title={t('of.min')}
                testId="of-min"
                active={minSize > 0}
                placement="bottom-end"
                groups={[
                  {
                    id: 'min',
                    label: t('of.min'),
                    options: [
                      { value: '0', label: t('of.min.all') },
                      ...sizes.map((s) => ({ value: String(s), label: `≥ ${s} ${base}` })),
                    ],
                    selected: [String(minSize)],
                    onChange: ([v]) => useFlowPrefs.getState().setMinSize(symbol, Number(v)),
                  },
                ]}
              />
            ) : null}
            {status.capabilities.depth ? (
              <IconButton
                icon={AlignRight}
                size={15}
                label={t('of.depth')}
                active={onChart}
                className="of-depth"
                data-testid="of-depth"
                onClick={() => useDepthPrefs.getState().toggle()}
              />
            ) : null}
            <VenueMenu
              venues={status.venues}
              share={book?.share}
              onChoose={admin ? openLevel2 : undefined}
              chooseLabel={status.kind === 'stock' ? t('of.source.settings') : undefined}
            />
          </div>
          {noneLive && !waiting ? (
            <PanelEmpty
              icon={Unplug}
              testId="of-none-live"
              title={
                status.kind === 'stock'
                  ? t('of.nonelive.source', { name: status.venues[0]!.name })
                  : t('of.nonelive.title')
              }
              text={reason ?? t('of.nonelive.text')}
              {...(admin && status.kind === 'stock' && needsSettings(status)
                ? {
                    action: {
                      label: t('of.source.settings'),
                      onClick: openLevel2,
                      testId: 'of-fix',
                    },
                  }
                : {})}
            />
          ) : (
            <div className={`of-views${split ? ' of-split' : ''}`}>
              {showBook ? (
                <div className="of-book">
                  {!status.capabilities.depth ? (
                    <p className="of-note">{t('of.nodepth')}</p>
                  ) : book ? (
                    <Headline book={book} names={names} />
                  ) : (
                    <p className="of-note" data-testid="of-loading">
                      {t('of.loading')}
                    </p>
                  )}
                  <div className="of-fill" ref={heightRef}>
                    {book && status.capabilities.depth ? <Ladder book={book} rows={rows} /> : null}
                  </div>
                </div>
              ) : null}
              {showTape ? (
                <div className="of-trades">
                  {status.capabilities.trades ? (
                    <Tape
                      trades={trades}
                      minSize={minSize}
                      names={names}
                      timeZone={resolveTimezone(
                        timeSetting ?? 'exchange',
                        status.kind === 'stock' ? 'America/New_York' : 'UTC',
                      )}
                    />
                  ) : (
                    <p className="of-note" data-testid="of-no-trades">
                      {t('of.notrades')}
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          )}
          <Notes status={status} quote={quote} partial={showBook && partial} />
        </>
      );
    }
  }

  return (
    <div className="of-panel" data-testid="of-panel" ref={widthRef}>
      {body}
    </div>
  );
}
