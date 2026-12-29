/** Profit and loss of a strategy by underlying price: at expiry, today and at a chosen date. */
import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useT } from '../../i18n';
import { fmtPrice, fmtSigned } from '../../sidebar/format';
import { useWidth } from '../../ui/useWidth';
import { fmtStrike } from '../chain';
import { fmtMoney } from '../money';
import { curve, strategyPnl } from './payoff';
import type { CurvePoint, PricingEnv, Strategy } from './types';

/** Drawn at the measured width; this stands in before it is known. */
const FALLBACK_W = 360;
const PAD = { l: 52, r: 8, t: 18, b: 22 };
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
  /** Price range of the expected move. */
  band?: readonly [number, number] | null;
  currency?: string | null;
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
  band = null,
  currency,
}: PayoffChartProps) {
  const t = useT();
  const [sizeRef, width] = useWidth();
  const W = width || FALLBACK_W;
  const H = W < 420 ? 230 : 300;
  const clipId = useId();
  const [at, setAt] = useState<number | null>(null);
  const [lo, hi] = range;
  const expiryPts = useMemo<CurvePoint[]>(
    () => curve(strategy, env, expirySec, [lo, hi]),
    [strategy, env, expirySec, lo, hi],
  );
  // The dashed curve: the value on the chosen date (today until the slider moves).
  const datePts = useMemo<CurvePoint[]>(
    () => curve(strategy, env, sliderSec ?? env.now, [lo, hi]),
    [strategy, env, sliderSec, lo, hi],
  );
  const ys = [...expiryPts, ...datePts].map((p) => p.y).filter(Number.isFinite);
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
      ref={sizeRef}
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
        height={H}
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
        {band && band[1] > lo && band[0] < hi ? (
          <g data-testid="opt-pay-band">
            <rect
              x={x(Math.max(lo, band[0]))}
              y={PAD.t - 12}
              width={x(Math.min(hi, band[1])) - x(Math.max(lo, band[0]))}
              height={H - PAD.b - PAD.t + 12}
              className="opt-pay-band"
            />
            <text x={x(Math.max(lo, band[0])) + 5} y={PAD.t} className="opt-axis">
              {t('opx.band')}
            </text>
          </g>
        ) : null}
        {yTicks.map((v) => (
          <g key={`y${v}`}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className="opt-grid" />
            <text x={PAD.l - 6} y={y(v) + 4} textAnchor="end" className="opt-axis">
              {fmtMoney(v, currency)}
            </text>
          </g>
        ))}
        {xTicks
          .filter((v) => spotX === null || Math.abs(x(v) - spotX) > 44)
          .map((v) => (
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
            <line x1={spotX} x2={spotX} y1={PAD.t + 6} y2={H - PAD.b} className="opt-spot-line" />
            <text x={spotX} y={H - 6} textAnchor="middle" className="opt-axis opt-axis-spot">
              {fmtPrice(env.spot, 2)}
            </text>
          </g>
        ) : null}
        <g data-testid="opt-pay-expiry">
          <path d={path(expiryPts)} clipPath={`url(#${clipId}-up)`} className="opt-pay-line up" />
          <path d={path(expiryPts)} clipPath={`url(#${clipId}-dn)`} className="opt-pay-line down" />
        </g>
        <path
          d={path(datePts)}
          className="opt-pay-line opt-pay-date"
          data-testid={sliderSec === null ? 'opt-pay-today' : 'opt-pay-slider'}
        />
        {breakevens
          .filter((b) => b >= lo && b <= hi)
          .map((b) => (
            <g key={`be${b}`} data-testid="opt-pay-be">
              <circle cx={x(b)} cy={zeroY} r={4} className="opt-pay-be" />
              <text x={x(b)} y={zeroY - 9} textAnchor="middle" className="opt-axis opt-axis-spot">
                {fmtPrice(b, 2)}
              </text>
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
                <circle key={r.id} cx={x(at)} cy={y(v)} r={2.8} className="opt-pay-dot" />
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
            <span key={r.id} data-testid={`opt-pay-val-${r.id}`}>
              {r.label}: {fmtSigned(v, 2)}
            </span>
          );
        })}
      </div>
      <p className="opt-pay-hint">{t('opt.sb.chart.hint')}</p>
    </div>
  );
}
