import { PALETTE } from '@tickerglass/engine';
import { Sigma } from 'lucide-react';
import { useT } from '../i18n';
import { PanelEmpty } from '../ui/PanelEmpty';
import type { OptionContract } from './api';
import { fmtStrike, smileSeries, smileStats, type SmilePoint } from './chain';
import { fmtPrice } from '../sidebar/format';

const W = 340;
const H = 190;
const PAD = { l: 38, r: 10, t: 10, b: 22 };
const TICKS = 4;

const CALL_COLOR = PALETTE.primary;
const PUT_COLOR = PALETTE.amber;

/** A step of 1, 2, 2.5, 5 or 10 times a power of ten that gives about `count` intervals over `span`. */
function niceStep(span: number, count: number): number {
  const raw = span / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const f = raw / pow;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * pow;
}

function ticks(lo: number, hi: number): number[] {
  if (!(hi > lo)) return [lo];
  const step = niceStep(hi - lo, TICKS);
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step)
    out.push(Number(v.toFixed(10)));
  return out;
}

/**
 * Implied volatility (percent) by strike, one line for calls and one for puts, with a marker at
 * the spot. Quotes under 1% IV are dead and left out. Hover a point for its value (SVG titles).
 */
export function SmileChart({
  calls,
  puts,
  spot,
}: {
  calls: readonly OptionContract[];
  puts: readonly OptionContract[];
  spot: number | null;
}) {
  const t = useT();
  const callPts = smileSeries(calls);
  const putPts = smileSeries(puts);
  const stats = smileStats([callPts, putPts], spot);
  if (!stats)
    return (
      <PanelEmpty
        icon={Sigma}
        title={t('opt.smile.emptyTitle')}
        text={t('opt.smile.empty')}
        testId="opt-smile-empty"
      />
    );

  const all = [...callPts, ...putPts];
  const xs = all.map((p) => p.strike);
  const xLo = Math.min(...xs);
  const xHi = Math.max(...xs);
  const yHi = stats.max.iv * 1.08;
  const yLo = Math.max(0, stats.min.iv * 0.9);
  const x = (v: number) =>
    PAD.l + (xHi > xLo ? ((v - xLo) / (xHi - xLo)) * (W - PAD.l - PAD.r) : (W - PAD.l - PAD.r) / 2);
  const y = (v: number) =>
    PAD.t + (yHi > yLo ? ((yHi - v) / (yHi - yLo)) * (H - PAD.t - PAD.b) : (H - PAD.t - PAD.b) / 2);
  const spotX = spot !== null && spot >= xLo && spot <= xHi ? x(spot) : null;

  const path = (pts: readonly SmilePoint[]) =>
    pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.strike).toFixed(1)} ${y(p.iv).toFixed(1)}`).join(' ');
  const line = (pts: readonly SmilePoint[], color: string, side: 'calls' | 'puts') => {
    if (pts.length === 0) return null;
    const name = t(side === 'calls' ? 'opt.side.calls' : 'opt.side.puts');
    return (
      <g data-testid={`opt-smile-${side}`}>
        <path d={path(pts)} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" />
        {pts.map((p) => (
          <circle key={p.strike} cx={x(p.strike)} cy={y(p.iv)} r={2.2} fill={color}>
            <title>
              {t('opt.smile.point', {
                side: name,
                strike: fmtStrike(p.strike),
                iv: `${fmtPrice(p.iv, 1)}%`,
              })}
            </title>
          </circle>
        ))}
      </g>
    );
  };

  const yTicks = ticks(yLo, yHi);
  const xTicks = ticks(xLo, xHi);
  const stat = (key: 'opt.smile.min' | 'opt.smile.atm' | 'opt.smile.max', p: SmilePoint | null) =>
    p ? (
      <span data-testid={`opt-smile-${key.slice(-3)}`}>
        {t(key, { iv: `${fmtPrice(p.iv, 1)}%`, strike: fmtStrike(p.strike) })}
      </span>
    ) : null;

  return (
    <div className="opt-smile" data-testid="opt-smile">
      <svg
        className="opt-smile-svg"
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        role="img"
        aria-label={t('opt.smile.label')}
      >
        {yTicks.map((v) => (
          <g key={`y${v}`}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className="opt-grid" />
            <text x={PAD.l - 5} y={y(v) + 3} textAnchor="end" className="opt-axis">
              {fmtPrice(v, 0)}%
            </text>
          </g>
        ))}
        {xTicks.map((v) => (
          <text key={`x${v}`} x={x(v)} y={H - 6} textAnchor="middle" className="opt-axis">
            {fmtStrike(v)}
          </text>
        ))}
        {spotX !== null ? (
          <g data-testid="opt-smile-spot">
            <line
              x1={spotX}
              x2={spotX}
              y1={PAD.t}
              y2={H - PAD.b}
              className="opt-spot-line"
              strokeDasharray="3 3"
            />
            <text x={spotX + 3} y={PAD.t + 8} className="opt-axis">
              {t('opt.smile.spot')}
            </text>
          </g>
        ) : null}
        {line(callPts, CALL_COLOR, 'calls')}
        {line(putPts, PUT_COLOR, 'puts')}
      </svg>
      <div className="opt-legend">
        <span style={{ color: CALL_COLOR }}>{t('opt.side.calls')}</span>
        <span style={{ color: PUT_COLOR }}>{t('opt.side.puts')}</span>
      </div>
      <div className="opt-smile-stats">
        {stat('opt.smile.min', stats.min)}
        {stat('opt.smile.atm', stats.atm)}
        {stat('opt.smile.max', stats.max)}
      </div>
    </div>
  );
}
