import { linearTicks, logTickSet } from './price-ticks';

export type PriceScaleMode = 'linear' | 'log' | 'percent' | 'indexed';

export interface PriceTick {
  /** Value in the scale's display units (price, or % / index for those modes). */
  value: number;
  y: number;
}

const MIN_LOG_PRICE = 1e-12;
/** Largest |log10(price)| the log scale may reach; headroom keeps 10 ** v finite past the margins. */
const MAX_LOG_EXP = 150;

/**
 * Vertical scale. Internally works in "internal" coordinates: price for linear,
 * log10(price) for log, percent change / index value relative to `base` for
 * percent / indexed modes. `range` is in internal coordinates.
 */
export class PriceScale {
  height = 0;
  mode: PriceScaleMode = 'linear';
  autoScale = true;
  /** Auto-scale fits the price series only and ignores indicators (used on the main pane). */
  priceOnly = false;
  invert = false;
  marginTop = 0.1;
  marginBottom = 0.08;
  /**
   * Minimum empty band (CSS px) kept along the visual bottom edge, e.g. for a
   * marker strip; the bottom margin is max(marginBottom * height, this).
   */
  reserveBottomPx = 0;
  /** Reference price for percent/indexed modes (first visible close). */
  base = 1;
  /** False until `setBase` ran once (or after a restore), so the first base is adopted, not rebased onto. */
  private baseKnown = false;
  min = 0;
  max = 1;

  /**
   * Update the percent/indexed reference price. With auto-scale off the stored
   * min/max are in base-relative units, so they are re-expressed against the new
   * base: the PRICE window (and thus what the user dragged/zoomed to) stays put
   * while panning horizontally changes the first visible close. Axis labels stay
   * relative to the new base. Linear/log are base-independent.
   */
  setBase(base: number): void {
    if (!(base > 0) || !Number.isFinite(base)) return;
    if (base === this.base) {
      this.baseKnown = true;
      return;
    }
    if (this.baseKnown && !this.autoScale && (this.mode === 'percent' || this.mode === 'indexed')) {
      const lo = this.fromInternal(this.min);
      const hi = this.fromInternal(this.max);
      this.base = base;
      this.min = this.toInternal(lo);
      this.max = this.toInternal(hi);
    } else {
      this.base = base;
    }
    this.baseKnown = true;
  }

  /** Forget the current base (e.g. after restoring saved min/max) so the next one is adopted as-is. */
  resetBase(): void {
    this.baseKnown = false;
  }

  toInternal(price: number): number {
    switch (this.mode) {
      case 'log':
        return Math.log10(Math.max(price, MIN_LOG_PRICE));
      case 'percent':
        return (price / this.base - 1) * 100;
      case 'indexed':
        return (price / this.base) * 100;
      default:
        return price;
    }
  }

  fromInternal(v: number): number {
    switch (this.mode) {
      case 'log':
        return 10 ** v;
      case 'percent':
        return (v / 100 + 1) * this.base;
      case 'indexed':
        return (v / 100) * this.base;
      default:
        return v;
    }
  }

  /** Internal value -> display value shown on the axis. */
  toDisplay(price: number): number {
    return this.mode === 'percent' || this.mode === 'indexed' ? this.toInternal(price) : price;
  }

  /** Margins in px, before the invert flip (the reserve sits at the visual bottom). */
  private get topPx(): number {
    const m = this.height * this.marginTop;
    return this.invert ? Math.max(m, this.reserveBottomPx) : m;
  }

  private get bottomPx(): number {
    const m = this.height * this.marginBottom;
    return this.invert ? m : Math.max(m, this.reserveBottomPx);
  }

  private get innerTop(): number {
    return this.topPx;
  }

  private get innerHeight(): number {
    return Math.max(1, this.height - this.topPx - this.bottomPx);
  }

  internalToY(v: number): number {
    const span = this.max - this.min || 1;
    const t = (this.max - v) / span;
    const y = this.innerTop + t * this.innerHeight;
    return this.invert ? this.height - y : y;
  }

  yToInternal(y: number): number {
    const yy = this.invert ? this.height - y : y;
    const span = this.max - this.min || 1;
    return this.max - ((yy - this.innerTop) / this.innerHeight) * span;
  }

  priceToY(price: number): number {
    return this.internalToY(this.toInternal(price));
  }

  yToPrice(y: number): number {
    return this.fromInternal(this.yToInternal(y));
  }

  /** Apply an auto-scale range given in price units. */
  setAutoRange(minPrice: number, maxPrice: number): void {
    if (!this.autoScale || !Number.isFinite(minPrice) || !Number.isFinite(maxPrice)) return;
    if (this.mode === 'log') {
      // Non-positive prices have no log: clamping them to MIN_LOG_PRICE would stretch the
      // axis to ~12 decades and squash every candle. Callers pass the smallest positive
      // value as `minPrice`; a leftover non-positive min collapses onto the max, and with
      // nothing positive at all fall back to 1..10.
      if (!(maxPrice > 0)) {
        this.min = 0;
        this.max = 1;
        return;
      }
      if (!(minPrice > 0)) minPrice = maxPrice;
    }
    let lo = this.toInternal(minPrice);
    let hi = this.toInternal(maxPrice);
    if (hi - lo < 1e-12) {
      const pad = Math.abs(hi) * 0.01 || 1;
      lo -= pad;
      hi += pad;
    }
    this.min = lo;
    this.max = hi;
  }

  /**
   * Fix the scale (auto-scale off) so that [minPrice, maxPrice] fills the area
   * between the margins. Ignored unless both are finite and minPrice < maxPrice.
   */
  setManualRange(minPrice: number, maxPrice: number): void {
    if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice) || !(minPrice < maxPrice)) return;
    const lo = this.toInternal(minPrice);
    const hi = this.toInternal(maxPrice);
    if (!(hi - lo > 1e-12)) return;
    this.autoScale = false;
    this.min = lo;
    this.max = hi;
  }

  /** Stretch around the centre; factor > 1 expands the visible range. */
  scaleBy(factor: number): void {
    this.autoScale = false;
    if (!(factor > 0) || !Number.isFinite(factor)) return;
    const mid = (this.min + this.max) / 2;
    const span = this.max - this.min;
    let next = span * factor;
    if (this.mode === 'log') {
      // Internal values are log10(price): keep 10 ** v finite (and non-zero).
      next = Math.min(Math.max(next, factor < 1 ? Math.min(span, 1e-9) : 1e-9), 2 * MAX_LOG_EXP);
    } else {
      const ref = Math.max(Math.abs(mid), 1e-9);
      const lo = 1e-9 * ref;
      const hi = 1e6 * Math.max(ref, 1);
      // Never fight the current span: only clamp in the direction of travel.
      if (factor < 1) next = Math.max(next, Math.min(lo, span));
      else next = Math.min(next, Math.max(hi, span));
    }
    let lo = mid - next / 2;
    let hi = mid + next / 2;
    if (this.mode === 'log') {
      if (lo < -MAX_LOG_EXP) [lo, hi] = [-MAX_LOG_EXP, -MAX_LOG_EXP + next];
      if (hi > MAX_LOG_EXP) [lo, hi] = [MAX_LOG_EXP - next, MAX_LOG_EXP];
    }
    if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) {
      this.min = lo;
      this.max = hi;
    }
  }

  panBy(dyPx: number): void {
    this.autoScale = false;
    const perPx = (this.max - this.min) / this.innerHeight;
    const d = dyPx * perPx * (this.invert ? -1 : 1);
    this.min += d;
    this.max += d;
  }

  ticks(minSpacingPx = 30): PriceTick[] {
    return this.tickSet(minSpacingPx).ticks;
  }

  /**
   * Axis ticks plus, for the log mode, the decimals of the finest tick step
   * used (null for the other modes, whose ticks share one step).
   */
  tickSet(minSpacingPx = 30): { ticks: PriceTick[]; decimals: number | null } {
    const target = Math.max(2, Math.floor(this.height / minSpacingPx));
    const lo = Math.min(this.yToInternal(this.height), this.yToInternal(0));
    const hi = Math.max(this.yToInternal(this.height), this.yToInternal(0));
    if (this.mode === 'log') {
      const pLo = 10 ** lo;
      const pHi = 10 ** hi;
      const set = logTickSet(pLo, pHi, minSpacingPx, (p) => this.priceToY(p));
      return {
        ticks: set.values.map((p) => ({ value: p, y: this.priceToY(p) })),
        decimals: set.decimals,
      };
    }
    // Linear, percent and indexed: nice steps in display units.
    return {
      ticks: linearTicks(lo, hi, target).map((v) => ({ value: v, y: this.internalToY(v) })),
      decimals: null,
    };
  }
}
