import { Fragment, useEffect, useState, type ReactNode } from 'react';
import type { FundamentalsData } from '@tickerglass/indicators';
import { errorMessage } from '../api/client';
import { useCapabilities, useProviderName, useProviderStore } from '../api/provider';
import type { Fundamentals } from '../api/types';
import { fetchEvents } from '../events/api';
import {
  fetchFundamentals,
  fundamentalsOf,
  StatementsUnavailableError,
} from '../indicators/fundamentals';
import { useT, type MessageKey } from '../i18n';
import { HeadActions } from '../navigator/headSlot';
import { assetClassKey } from '../portfolio/useClassification';
import { isStatsSymbol } from '../statistics/symbol';
import { useChartView } from '../store/chartView';
import { useUiStore } from '../store/ui';
import { ErrorBox } from '../ui/ErrorBox';
import { Segmented } from '../ui/Segmented';
import { Skeleton } from '../ui/Skeleton';
import { EmptyBox } from './Boxes';
import { FlowBlock } from './FlowBlock';
import { PeersBlock } from './PeersBlock';
import { BASES, useFundamentalsPrefs, type Basis } from './prefs';
import { StatementsBlock } from './StatementsBlock';
import { periodCounts } from './statements';
import { ValuationBlock } from './ValuationBlock';
import { useSymbolMeta } from '../watchlist/page/symbolMeta';
import './fundamentals.css';

const BASIS_KEYS: Record<Basis, MessageKey> = {
  annual: 'fund.basis.annual',
  quarterly: 'fund.basis.quarterly',
};

type Load =
  | { kind: 'loading' }
  | { kind: 'unsupported' }
  | { kind: 'error'; error: string }
  | { kind: 'ready'; res: Fundamentals; data: FundamentalsData | null };

/** The symbol's statements (and splits, best effort); re-asks when the symbol changes. */
function useFundamentalsData(symbol: string, enabled: boolean) {
  const [nonce, setNonce] = useState(0);
  const [done, setDone] = useState<{ key: string; load: Load } | null>(null);
  const key = `${symbol}|${nonce}`;

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const finish = (load: Load) => alive && setDone({ key, load });
    (async () => {
      try {
        const res = await fetchFundamentals(symbol);
        const events = useProviderStore.getState().capabilities.events.includes('splits')
          ? await fetchEvents(symbol).catch(() => null)
          : null;
        finish({ kind: 'ready', res, data: fundamentalsOf(res, events) });
      } catch (e) {
        finish(
          e instanceof StatementsUnavailableError
            ? { kind: 'unsupported' }
            : { kind: 'error', error: errorMessage(e) },
        );
      }
    })();
    return () => {
      alive = false;
    };
  }, [symbol, enabled, key]);

  const load: Load = done && done.key === key ? done.load : { kind: 'loading' };
  return { load, retry: () => setNonce((n) => n + 1) };
}

/** Kinds of symbol that are never a company, so statements will not turn up later. */
const NO_COMPANY: Partial<Record<string, MessageKey>> = {
  futures: 'fdx.none.company',
  crypto: 'fdx.none.company',
  currency: 'fdx.none.company',
  index: 'fdx.none.company',
  etf: 'fdx.none.fund',
  fund: 'fdx.none.fund',
  economic: 'fdx.none.economic',
};

function NoCompany({ symbol, text }: { symbol: string; text: MessageKey }) {
  const t = useT();
  const name = useSymbolMeta(symbol)?.name ?? symbol;
  return <NoStatements text={t(text, { name })} testId="fund-empty" />;
}

function NoStatements({ text, testId }: { text: string; testId: string }) {
  const t = useT();
  return (
    <EmptyBox
      title={t('fund.noStatementsTitle')}
      text={text}
      testId={testId}
      action={{
        label: t('fdx.none.search'),
        onClick: () => useUiStore.getState().openDialog('symbolSearch'),
      }}
    />
  );
}

/** Annual or quarterly, for the whole page: in the header when wide, else above the flow. */
function BasisSwitch() {
  const t = useT();
  const basis = useFundamentalsPrefs((s) => s.basis);
  const wide = useUiStore((s) => s.navWide);
  const control = (
    <Segmented
      label={t('fund.basis')}
      options={BASES.map((b) => ({ value: b, label: t(BASIS_KEYS[b]) }))}
      value={basis}
      onChange={useFundamentalsPrefs.getState().setBasis}
      testId="fund-basis"
    />
  );
  // Docked, the header has no room beside the symbol and its price.
  return wide ? <HeadActions>{control}</HeadActions> : <div className="fv-basis">{control}</div>;
}

export function FundamentalsPanel() {
  const t = useT();
  const provider = useProviderName();
  const caps = useCapabilities();
  const basis = useFundamentalsPrefs((s) => s.basis);
  const symbol = useChartView((s) => s.symbol);
  const stats = isStatsSymbol(symbol);
  const { load, retry } = useFundamentalsData(symbol, caps.fundamentalsStatements && !stats);

  const unsupported = !caps.fundamentalsStatements || load.kind === 'unsupported';
  const periods = load.kind === 'ready' ? periodCounts(load.res) : null;
  const ready =
    !unsupported && load.kind === 'ready' && periods!.annual + periods!.quarterly > 0 ? load : null;

  const type = stats
    ? 'economic'
    : load.kind === 'ready'
      ? assetClassKey((load.res.info as { quoteType?: string } | undefined)?.quoteType)
      : null;
  const noCompany = ready ? undefined : NO_COMPANY[type ?? ''];
  // One big empty message at a time: peers then show only when there are some.
  const hero = !!noCompany || unsupported || (load.kind === 'ready' && !ready);

  let main: ReactNode;
  if (noCompany) main = <NoCompany symbol={symbol} text={noCompany} />;
  else if (unsupported)
    main = (
      <EmptyBox
        title={t('fund.unsupportedTitle')}
        text={t('fund.unsupported', { provider })}
        testId="fund-unsupported"
      />
    );
  else if (load.kind === 'loading') main = <Skeleton />;
  else if (load.kind === 'error')
    main = (
      <div className="sx-block">
        <ErrorBox message={t('fund.error', { error: load.error })} retry={retry} />
      </div>
    );
  else if (!ready) main = <NoStatements text={t('fund.noStatements')} testId="fund-empty" />;
  else
    main = (
      // A new symbol or basis starts at its latest period, with every row closed.
      <Fragment key={`${symbol}|${basis}`}>
        <FlowBlock res={ready.res} basis={basis} />
        <StatementsBlock res={ready.res} basis={basis} />
      </Fragment>
    );

  return (
    <div className="sx fv" data-testid="fund-panel">
      <div className="sx-cols">
        <div className="sx-rule">
          {/* Kept while loading, so it does not pop in above the page. */}
          {ready || (load.kind === 'loading' && !hero) ? <BasisSwitch /> : null}
          {main}
        </div>
        <aside className="sx-side sx-rule">
          {ready ? (
            <ValuationBlock
              key={`val-${symbol}`}
              symbol={symbol}
              basis={basis}
              data={ready.data}
              info={ready.res.info ?? {}}
            />
          ) : null}
          {stats ? null : <PeersBlock key={`peers-${symbol}`} symbol={symbol} quiet={hero} />}
        </aside>
      </div>
    </div>
  );
}
