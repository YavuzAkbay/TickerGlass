import { useMemo, useState } from 'react';
import type { Fundamentals } from '../api/types';
import { useT, type MessageKey } from '../i18n';
import { fmtSigned, isNum } from '../sidebar/format';
import { useWidth } from '../ui/useWidth';
import { EmptyBox } from './Boxes';
import { buildFlow, NARROW_W, NODE_W, type FlowKey } from './flow';
import type { Basis } from './prefs';
import { fmtAmount, periodLabel, statementOf, statementTable } from './statements';

const NAMES: Record<FlowKey, MessageKey> = {
  revenue: 'fdx.node.revenue',
  gross: 'fdx.node.gross',
  operating: 'fdx.node.operating',
  net: 'fdx.node.net',
  cogs: 'fdx.node.cogs',
  opex: 'fdx.node.opex',
  tax: 'fdx.node.tax',
  costs: 'fdx.node.costs',
  rest: 'fdx.node.rest',
  other: 'fdx.node.other',
};
const SHORT_NAMES: Partial<Record<FlowKey, MessageKey>> = {
  gross: 'fdx.node.grossShort',
  operating: 'fdx.node.operatingShort',
  cogs: 'fdx.node.cogsShort',
  opex: 'fdx.node.opexShort',
  costs: 'fdx.node.costsShort',
  rest: 'fdx.node.restShort',
};
const LOSS_NAMES: Partial<Record<FlowKey, MessageKey>> = {
  gross: 'fdx.node.grossLoss',
  operating: 'fdx.node.operatingLoss',
  net: 'fdx.node.netLoss',
};
/** Below this there is no room for the share of revenue beside each value. */
const TINY_W = 340;

interface Period {
  t: number;
  revenue: number | null;
  gross: number | null;
  operating: number | null;
  net: number | null;
  revenueYoy: number | null;
  netYoy: number | null;
}

/** The income lines per period, oldest first. */
function incomePeriods(res: Fundamentals, basis: Basis): Period[] {
  const table = statementTable(statementOf(res, 'income', basis), 'income', false);
  if (!table) return [];
  const row = (id: string) => table.rows.find((r) => r.id === id);
  const revenue = row('revenue');
  const gross = row('grossProfit');
  const operating = row('operatingIncome');
  const net = row('netIncome');
  return table.periods
    .map((t, i) => ({
      t,
      revenue: revenue?.values[i] ?? null,
      gross: gross?.values[i] ?? null,
      operating: operating?.values[i] ?? null,
      net: net?.values[i] ?? null,
      revenueYoy: revenue?.yoy?.[i] ?? null,
      // A percentage across a loss reads backwards.
      netYoy:
        (net?.values[i] ?? -1) >= 0 && (net?.yoy?.[i] ?? 0) > -100 ? (net?.yoy?.[i] ?? null) : null,
    }))
    .reverse();
}

function Diagram({ period }: { period: Period }) {
  const t = useT();
  const [ref, width] = useWidth();
  const { diagram, figures } = useMemo(() => buildFlow(period, width), [period, width]);
  const narrow = width < NARROW_W;
  const share = (v: number) =>
    isNum(period.revenue) && period.revenue > 0
      ? `${Math.round((v / period.revenue) * 100)}%`
      : null;
  const text = (v: number, withShare: boolean) => {
    const pct = withShare ? share(v) : null;
    return pct ? `${fmtAmount(v)}, ${pct}` : fmtAmount(v);
  };
  const name = (key: FlowKey, value: number, short = false) =>
    t(((value < 0 ? LOSS_NAMES[key] : undefined) ?? (short && SHORT_NAMES[key])) || NAMES[key]);
  const summary = [...(diagram?.nodes ?? [])]
    .map((n) => `${name(n.key, n.value)} ${fmtAmount(n.value)}`)
    .join(', ');
  return (
    <div ref={ref} className="fv-flow" data-testid="fund-flow">
      {diagram ? (
        <svg width={width} height={diagram.height} role="img" aria-label={summary}>
          {diagram.links.map((l) => (
            <path key={l.key} className={`fv-link ${l.tone}`} d={l.d} />
          ))}
          {diagram.nodes.map((n) => (
            <g key={n.key} data-testid={`fund-flow-${n.key}`}>
              <rect
                className={`fv-node ${n.tone}`}
                x={n.x}
                y={n.y}
                width={NODE_W}
                height={n.h}
                rx={2}
              />
              {n.label ? (
                <text x={n.label.x} y={n.label.y} textAnchor={n.label.anchor}>
                  <tspan>{name(n.key, n.value, narrow)}</tspan>
                  <tspan className="fv-flow-value" x={n.label.x} dy={15}>
                    {text(n.value, width >= TINY_W)}
                  </tspan>
                </text>
              ) : null}
            </g>
          ))}
        </svg>
      ) : null}
      {figures.length ? (
        <dl className="sx-stats fv-figures" data-testid="fund-flow-figures">
          {figures.map((f) => (
            <div key={f.key} data-testid={`fund-figure-${f.key}`}>
              <dt>{name(f.key, f.value)}</dt>
              <dd>{text(f.value, f.key !== 'revenue')}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

/** The selected period's flow, with one pair of bars per period to pick from. */
export function FlowBlock({ res, basis }: { res: Fundamentals; basis: Basis }) {
  const t = useT();
  const periods = useMemo(() => incomePeriods(res, basis), [res, basis]);
  const [picked, setPicked] = useState<number | null>(null);
  const period = periods.find((p) => p.t === picked) ?? periods[periods.length - 1];
  if (!period)
    return (
      <div className="sx-block">
        <EmptyBox
          title={t('fund.noStatementTitle')}
          text={t('fund.noStatement')}
          testId="fund-flow-empty"
        />
      </div>
    );
  const top = Math.max(
    1,
    ...periods.flatMap((p) => [Math.abs(p.revenue ?? 0), Math.abs(p.net ?? 0)]),
  );
  const yoy = (v: number) => fmtSigned(v, 1, '%');
  const { revenueYoy, netYoy } = period;
  const bar = (v: number | null) => (
    <i
      className={v !== null && v < 0 ? 'loss' : undefined}
      style={{ height: `${(Math.abs(v ?? 0) / top) * 100}%` }}
    />
  );
  return (
    <div className="sx-block">
      <div className="sx-head">
        <h3 data-testid="fund-flow-title">
          {t('fdx.flow.title', { period: periodLabel(period.t) })}
        </h3>
        <span className="sx-spacer" />
        {revenueYoy !== null || netYoy !== null ? (
          <span className="sx-hint" data-testid="fund-flow-yoy">
            {revenueYoy !== null && netYoy !== null
              ? t('fdx.yoy.both', { revenue: yoy(revenueYoy), net: yoy(netYoy) })
              : revenueYoy !== null
                ? t('fdx.yoy.revenue', { revenue: yoy(revenueYoy) })
                : t('fdx.yoy.net', { net: yoy(netYoy!) })}
          </span>
        ) : null}
      </div>
      <Diagram period={period} />
      <div className="fv-strip" role="group" aria-label={t('fdx.flow.pick')}>
        {periods.map((p) => {
          const label = t('fdx.flow.periodLabel', {
            period: periodLabel(p.t),
            revenue: fmtAmount(p.revenue),
            net: fmtAmount(p.net),
          });
          return (
            <button
              key={p.t}
              type="button"
              aria-pressed={p === period}
              aria-label={label}
              title={label}
              data-testid="fund-period"
              onClick={() => setPicked(p.t)}
            >
              <span className="fv-strip-bars">
                {bar(p.revenue)}
                {bar(p.net)}
              </span>
              {periodLabel(p.t)}
            </button>
          );
        })}
      </div>
      <p className="sx-hint fv-strip-hint">{t('fdx.flow.legend')}</p>
    </div>
  );
}
