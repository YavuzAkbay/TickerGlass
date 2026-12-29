import { ChevronDown } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { errorMessage } from '../api/client';
import { commands } from '../commands/registry';
import { useT, type MessageKey } from '../i18n';
import { cachedPeers, fetchPeers, type PeerRow, type PeersResponse } from '../peers/api';
import { peerScale } from '../peers/scale';
import { changeClass, fmtCap, fmtMultiple, fmtPrice, fmtSigned, isNum } from '../sidebar/format';
import { ErrorBox } from '../ui/ErrorBox';
import { Gauge } from '../ui/Gauge';
import { Skeleton } from '../ui/Skeleton';
import { EmptyBox } from './Boxes';

interface State {
  key: string;
  data?: PeersResponse;
  error?: string;
}

/** Peers of `symbol`; shows a warm cached answer at once, refetches when the symbol changes. */
function usePeers(symbol: string) {
  const [nonce, setNonce] = useState(0);
  const [res, setRes] = useState<State | null>(null);
  const key = `${symbol}|${nonce}`;

  useEffect(() => {
    const ctl = new AbortController();
    fetchPeers(symbol, undefined, ctl.signal).then(
      (data) => !ctl.signal.aborted && setRes({ key, data }),
      (e: unknown) => !ctl.signal.aborted && setRes({ key, error: errorMessage(e) }),
    );
    return () => ctl.abort();
  }, [symbol, key]);

  const current = res && res.key === key ? res : null;
  const data = current?.data ?? (nonce === 0 ? cachedPeers(symbol) : undefined);
  return {
    data,
    error: current?.error ?? null,
    loading: !data && !current,
    retry: () => setNonce((n) => n + 1),
  };
}

const open = (symbol: string) => commands.execute('chart.setSymbol', symbol);
const fmtYield = (v: number | null) => (isNum(v) ? `${fmtPrice(v, 2)}%` : fmtPrice(null));

const MEASURES: {
  field: 'pe' | 'fwdPe' | 'divYield' | 'perf1y';
  label: MessageKey;
  fmt: (v: number | null) => string;
}[] = [
  { field: 'pe', label: 'fund.peers.pe', fmt: fmtMultiple },
  { field: 'fwdPe', label: 'fdx.peers.fwdPe', fmt: fmtMultiple },
  { field: 'divYield', label: 'fdx.peers.yield', fmt: fmtYield },
  { field: 'perf1y', label: 'fdx.peers.perf1y', fmt: (v) => fmtSigned(v, 1, '%') },
];

/** The symbol against its peers on one scale per measure. */
export function PeerGauges({ rows }: { rows: PeerRow[] }) {
  const t = useT();
  const self = rows.find((r) => r.self);
  const others = rows.filter((r) => !r.self);
  return (
    <>
      {MEASURES.map(({ field, label, fmt }) => {
        const scale = peerScale(rows.map((r) => r[field]).filter(isNum));
        if (!scale) return null;
        const value = self?.[field] ?? null;
        const name = t(label);
        const lo = fmt(scale.lo);
        const hi = fmt(scale.hi);
        return (
          <div key={field} className="fv-measure" data-testid={`fund-peer-gauge-${field}`}>
            <div>
              <span>{name}</span>
              <span className="sx-num fv-now">{fmt(value)}</span>
            </div>
            <Gauge
              lo={scale.lo}
              hi={scale.hi}
              value={value}
              dots={others.flatMap((r) => {
                const v = r[field];
                return isNum(v) ? [{ value: v, label: `${r.symbol} ${fmt(v)}` }] : [];
              })}
              ends={[
                scale.below ? t('fdx.peers.orLess', { value: lo }) : lo,
                scale.above ? t('fdx.peers.orMore', { value: hi }) : hi,
              ]}
              label={t('fdx.peers.gauge', {
                metric: name,
                symbol: self?.symbol ?? '',
                value: fmt(value),
              })}
            />
          </div>
        );
      })}
    </>
  );
}

/** Peer table, the requested symbol's own row first and highlighted; a click opens a peer on the chart. */
export function PeersTable({ data }: { data: PeersResponse }) {
  const t = useT();
  return (
    <div className="fv-scroll">
      <table className="fv-table fv-peers" data-testid="fund-peers">
        <thead>
          <tr>
            <th scope="col">{t('fund.peers.symbol')}</th>
            <th scope="col" className="rs-num">
              {t('fund.peers.mcap')}
            </th>
            <th scope="col" className="rs-num">
              {t('fund.peers.pe')}
            </th>
            <th scope="col" className="rs-num">
              {t('fund.peers.fwdPe')}
            </th>
            <th scope="col" className="rs-num">
              {t('fund.peers.yield')}
            </th>
            <th scope="col" className="rs-num">
              {t('fund.peers.perf1y')}
            </th>
            <th scope="col" className="rs-num">
              {t('fund.peers.chg1d')}
            </th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr
              key={r.symbol}
              className={`fv-peer${r.self ? ' self' : ''}`}
              data-testid={`fund-peer-${r.symbol}`}
              aria-current={r.self ? 'true' : undefined}
              title={r.name ?? undefined}
              onClick={() => open(r.symbol)}
            >
              <th scope="row">
                <button type="button" className="fv-peer-btn">
                  <span className="fv-peer-sym">{r.symbol}</span>
                  {r.name ? <span className="fv-peer-name">{r.name}</span> : null}
                </button>
              </th>
              <td className="rs-num">{fmtCap(r.mcap)}</td>
              <td className="rs-num">{fmtMultiple(r.pe)}</td>
              <td className="rs-num">{fmtMultiple(r.fwdPe)}</td>
              <td className="rs-num">{fmtYield(r.divYield)}</td>
              <td className={`rs-num ${changeClass(r.perf1y, 1)}`}>
                {fmtSigned(r.perf1y, 1, '%')}
              </td>
              <td className={`rs-num ${changeClass(r.chg1d, 2)}`}>{fmtSigned(r.chg1d, 2, '%')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** `quiet`: the page already says there is nothing, so show peers only if there are any. */
export function PeersBlock({ symbol, quiet = false }: { symbol: string; quiet?: boolean }) {
  const t = useT();
  const { data, error, loading, retry } = usePeers(symbol);
  const [all, setAll] = useState(false);
  const none = !data || data.rows.every((r) => r.self);
  if (quiet && none && (loading || !error)) return null;

  let body: ReactNode;
  if (loading) {
    body = <Skeleton />;
  } else if (error && !data) {
    body = <ErrorBox message={t('fund.peers.error', { error })} retry={retry} />;
  } else if (!data || none) {
    body = (
      <EmptyBox
        title={t('fund.peers.emptyTitle')}
        text={t('fund.peers.empty')}
        testId="fund-peers-empty"
      />
    );
  } else {
    const group = data.basis === 'industry' ? data.industry : data.sector;
    const others = data.rows.filter((r) => !r.self);
    body = (
      <>
        {group ? (
          <p className="sx-hint fv-lead" data-testid="fund-peers-basis">
            {t(data.basis === 'industry' ? 'fund.peers.byIndustry' : 'fund.peers.bySector', {
              name: group,
            })}
          </p>
        ) : null}
        <p className="sx-hint fv-lead">
          {t('fdx.peers.hint', { count: others.length, symbol: data.symbol })}
        </p>
        <PeerGauges rows={data.rows} />
        <button
          type="button"
          className="fv-more"
          aria-expanded={all}
          data-testid="fund-peers-all"
          onClick={() => setAll(!all)}
        >
          <ChevronDown size={14} aria-hidden="true" />
          {t('fdx.peers.all')}
        </button>
        {all ? <PeersTable data={data} /> : null}
        <p className="fv-note">{t('fund.peers.note')}</p>
      </>
    );
  }
  return (
    <div className="sx-block">
      <div className="sx-head fv-side-head">
        <h3>{t('fdx.peers.title')}</h3>
      </div>
      {body}
    </div>
  );
}
