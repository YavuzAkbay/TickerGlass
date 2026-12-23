/** Profit and loss of a strategy by underlying price: at expiry, today and at a chosen date. */
import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useT } from '../../i18n';
import { fmtPrice, fmtSigned } from '../../sidebar/format';
import { fmtStrike } from '../chain';
import { curve, strategyPnl } from './payoff';
import type { CurvePoint, PricingEnv, Strategy } from './types';

const W = 340;
const H = 210;
const PAD = { l: 44, r: 10, t: 10, b: 22 };
const TICKS = 4;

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

export interface PayoffChartProps {
  strategy: Strategy;
  env: PricingEnv;
  /** Price axis `[lo, hi]`. */
  range: readonly [number, number];
  /** Unix seconds of the expiry curve (the first expiry, or now for stock only). */
  expirySec: number;
  /** Unix seconds of the slider curve; null hides it. */
  sliderSec: number | null;
  /** Days from now of the slider curve, for its label. */
  sliderDays?: number;
  breakevens: readonly number[];
}

/** Hover or arrow keys read the P&L of every curve at one price (the readout is also live text). */
export function PayoffChart({
  strategy,
  env,
  range,
  expirySec,
  sliderSec,
  sliderDays = 0,
  breakevens,
}: PayoffChartProps) {
  const t = useT();
  const clipId = useId();
  const [at, setAt] = useState<number | null>(null);
  const [lo, hi] = range;
  const expiryPts = useMemo<CurvePoint[]>(
    () => curve(strategy, env, expirySec, [lo, hi]),
    [strategy, env, expirySec, lo, hi],
  );
  const todayPts = useMemo<CurvePoint[]>(
    () => curve(strategy, env, env.now, [lo, hi]),
    [strategy, env, lo, hi],
  );
  const sliderPts = useMemo<CurvePoint[]>(
    () => (sliderSec !== null ? curve(strategy, env, sliderSec, [lo, hi]) : []),
    [strategy, env, sliderSec, lo, hi],
  );
  const ys = [...expiryPts, ...todayPts, ...sliderPts].map((p) => p.y).filter(Number.isFinite);
  const yMin = Math.min(0, ...ys);
  const yMax = Math.max(0, ...ys);
  const padY = (yMax - yMin || 1) * 0.08;
  const yLo = yMin - padY;
  const yHi = yMax + padY;
  const x = (v: number) => PAD.l + ((v - lo) / (hi - lo || 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + ((yHi - v) / (yHi - yLo || 1)) * (H - PAD.t - PAD.b);
  const zeroY = y(0);

  // Non-finite points are skipped; the line restarts after the gap.
  const path = (pts: readonly CurvePoint[]) => {
    let gap = true;
    const out: string[] = [];
    for (const p of pts) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        gap = true;
        continue;
      }
      out.push(`${gap ? 'M' : 'L'}${x(p.x).toFixed(1)} ${y(p.y).toFixed(1)}`);
      gap = false;
    }
    return out.join(' ');
  };
  const finiteExpiry = expiryPts.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const first = finiteExpiry[0];
  const last = finiteExpiry[finiteExpiry.length - 1];
  const area =
    first && last
      ? `${path(finiteExpiry)} L${x(last.x).toFixed(1)} ${zeroY.toFixed(1)} L${x(first.x).toFixed(1)} ${zeroY.toFixed(1)} Z`
      : '';

  const price = at ?? env.spot;
  const readout: { id: string; label: string; sec: number }[] = [
    { id: 'expiry', label: t('opt.sb.chart.expiry'), sec: expirySec },
    { id: 'today', label: t('opt.sb.chart.today'), sec: env.now },
  ];
  if (sliderSec !== null)
    readout.push({
      id: 'slider',
      label: t('opt.sb.chart.slider', { days: String(sliderDays) }),
      sec: sliderSec,
    });

  const fromPointer = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width <= 0) return;
    const px = ((e.clientX - r.left) / r.width) * W;
    setAt(Math.min(hi, Math.max(lo, lo + ((px - PAD.l) / (W - PAD.l - PAD.r)) * (hi - lo))));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = ((hi - lo) / 100) * (e.shiftKey ? 10 : 1);
    if (e.key === 'ArrowLeft') setAt(Math.max(lo, price - step));
    else if (e.key === 'ArrowRight') setAt(Math.min(hi, price + step));
    else if (e.key === 'Home' || e.key === 'Escape') setAt(null);
    else return;
    e.preventDefault();
  };

  const spotX = env.spot >= lo && env.spot <= hi ? x(env.spot) : null;
  const yTicks = ticks(yLo, yHi);
  const xTicks = ticks(lo, hi);

  return (
    <div
      className="opt-pay"
      data-testid="opt-payoff"
      role="group"
      tabIndex={0}
      aria-label={t('opt.sb.chart.label')}
      onKeyDown={onKey}
      onBlur={() => setAt(null)}
    >
      <svg
        className="opt-pay-svg"
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        role="img"
        aria-label={t('opt.sb.chart.label')}
        onPointerMove={fromPointer}
        onPointerLeave={() => setAt(null)}
      >
        <defs>
          <clipPath id={`${clipId}-up`}>
            <rect x={0} y={0} width={W} height={Math.max(0, zeroY)} />
          </clipPath>
          <clipPath id={`${clipId}-dn`}>
            <rect x={0} y={zeroY} width={W} height={Math.max(0, H - zeroY)} />
          </clipPath>
        </defs>
        {yTicks.map((v) => (
          <g key={`y${v}`}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className="opt-grid" />
            <text x={PAD.l - 5} y={y(v) + 3} textAnchor="end" className="opt-axis">
              {fmtPrice(v, 0)}
            </text>
          </g>
        ))}
        {xTicks.map((v) => (
          <text key={`x${v}`} x={x(v)} y={H - 6} textAnchor="middle" className="opt-axis">
            {fmtStrike(v)}
          </text>
        ))}
        {area ? (
          <g data-testid="opt-pay-tint">
            <path d={area} clipPath={`url(#${clipId}-up)`} className="opt-pay-profit" />
            <path d={area} clipPath={`url(#${clipId}-dn)`} className="opt-pay-loss" />
          </g>
        ) : null}
        <line
          x1={PAD.l}
          x2={W - PAD.r}
          y1={zeroY}
          y2={zeroY}
          className="opt-pay-zero"
          data-testid="opt-pay-zero"
        />
        {spotX !== null ? (
          <g data-testid="opt-pay-spot">
            <line
              x1={spotX}
              x2={spotX}
              y1={PAD.t}
              y2={H - PAD.b}
              className="opt-spot-line"
              strokeDasharray="3 3"
            />
            <text x={spotX + 3} y={PAD.t + 8} className="opt-axis">
              {t('opt.sb.chart.spot')}
            </text>
          </g>
        ) : null}
        {sliderPts.length ? (
          <path
            d={path(sliderPts)}
            fill="none"
            className="opt-pay-c-slider"
            strokeWidth={1.4}
            strokeDasharray="1 3"
            strokeLinejoin="round"
            data-testid="opt-pay-slider"
          />
        ) : null}
        <path
          d={path(todayPts)}
          fill="none"
          className="opt-pay-c-today"
          strokeWidth={1.4}
          strokeDasharray="4 3"
          strokeLinejoin="round"
          data-testid="opt-pay-today"
        />
        <path
          d={path(expiryPts)}
          fill="none"
          className="opt-pay-c-expiry"
          strokeWidth={1.8}
          strokeLinejoin="round"
          data-testid="opt-pay-expiry"
        />
        {breakevens
          .filter((b) => b >= lo && b <= hi)
          .map((b) => (
            <g key={`be${b}`} data-testid="opt-pay-be">
              <line x1={x(b)} x2={x(b)} y1={zeroY - 4} y2={zeroY + 4} className="opt-pay-be" />
              <title>{fmtPrice(b, 2)}</title>
            </g>
          ))}
        {at !== null ? (
          <g>
            <line
              x1={x(at)}
              x2={x(at)}
              y1={PAD.t}
              y2={H - PAD.b}
              className="opt-pay-cross"
              data-testid="opt-pay-cross"
            />
            {/* A dot on every curve marks the values the readout names. */}
            {readout.map((r) => {
              const v = strategyPnl(strategy, at, r.sec, env);
              return Number.isFinite(v) ? (
                <circle
                  key={r.id}
                  cx={x(at)}
                  cy={y(v)}
                  r={2.8}
                  className={`opt-pay-dot opt-pay-c-${r.id}`}
                />
              ) : null;
            })}
          </g>
        ) : null}
      </svg>
      <div className="opt-pay-readout" aria-live="polite" data-testid="opt-pay-readout">
        <span className="opt-pay-price">
          {t('opt.sb.chart.readout', { price: fmtPrice(price, 2) })}
        </span>
        {readout.map((r) => {
          const v = strategyPnl(strategy, price, r.sec, env);
          return (
            <span key={r.id} className={`opt-pay-c-${r.id}`} data-testid={`opt-pay-val-${r.id}`}>
              {r.label}: {fmtSigned(v, 2)}
            </span>
          );
        })}
      </div>
      <p className="opt-pay-hint">{t('opt.sb.chart.hint')}</p>
    </div>
  );
}
