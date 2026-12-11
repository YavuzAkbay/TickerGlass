import { useEffect, useState } from 'react';
import { errorMessage } from '../api/client';
import { commands } from '../commands/registry';
import { useT } from '../i18n';
import { cachedPeers, fetchPeers, type PeersResponse } from '../peers/api';
import { changeClass, fmtCap, fmtMultiple, fmtPrice, fmtSigned } from '../sidebar/format';
import { ErrorBox } from '../ui/ErrorBox';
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
              onClick={() => commands.execute('chart.setSymbol', r.symbol)}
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
              <td className="rs-num">
                {typeof r.divYield === 'number' ? `${fmtPrice(r.divYield, 2)}%` : fmtPrice(null)}
              </td>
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

export function PeersTab({ symbol }: { symbol: string }) {
  const t = useT();
  const { data, error, loading, retry } = usePeers(symbol);

  let body;
  if (loading) {
    body = <Skeleton />;
  } else if (error && !data) {
    body = (
      <ErrorBox className="fv-error" message={t('fund.peers.error', { error })} retry={retry} />
    );
  } else if (!data || data.rows.every((r) => r.self)) {
    body = (
      <EmptyBox
        title={t('fund.peers.emptyTitle')}
        text={t('fund.peers.empty')}
        testId="fund-peers-empty"
      />
    );
  } else {
    const group = data.basis === 'industry' ? data.industry : data.sector;
    body = (
      <>
        {group ? (
          <p className="fv-basis" data-testid="fund-peers-basis">
            {t(data.basis === 'industry' ? 'fund.peers.byIndustry' : 'fund.peers.bySector', {
              name: group,
            })}
          </p>
        ) : null}
        <PeersTable data={data} />
      </>
    );
  }
  return (
    <>
      <div className="fv-body">{body}</div>
      <p className="fv-note">{t('fund.peers.note')}</p>
    </>
  );
}
