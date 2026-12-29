/** The scale of one peer comparison: a far outlier must not squash everyone else into a dot. */
export interface PeerScale {
  lo: number;
  hi: number;
  /** Values exist beyond that end. */
  below: boolean;
  above: boolean;
}

function quantile(sorted: readonly number[], q: number): number {
  const at = (sorted.length - 1) * q;
  const i = Math.floor(at);
  const next = sorted[i + 1] ?? sorted[i]!;
  return sorted[i]! + (next - sorted[i]!) * (at - i);
}

/** Min to max, cut at 1.5 interquartile ranges beyond the quartiles (needs four values). */
export function peerScale(values: readonly number[]): PeerScale | null {
  const v = [...values].sort((a, b) => a - b);
  if (v.length === 0) return null;
  let inside = v;
  if (v.length >= 4) {
    const q1 = quantile(v, 0.25);
    const q3 = quantile(v, 0.75);
    const reach = (q3 - q1) * 1.5;
    inside = v.filter((x) => x >= q1 - reach && x <= q3 + reach);
  }
  const lo = inside[0]!;
  const hi = inside[inside.length - 1]!;
  return { lo, hi, below: v[0]! < lo, above: v[v.length - 1]! > hi };
}
