/** Black-Scholes pricing and Greeks (no dividends), per share. Roadmap v4 D7a. */

export interface BsInput {
  /** Underlying price. */
  S: number;
  /** Strike. */
  K: number;
  /** Years to expiry. */
  T: number;
  /** Volatility as a fraction (0.25 is 25%). */
  vol: number;
  /** Risk-free rate as a fraction. */
  r: number;
  call: boolean;
}

export interface BsGreeks {
  delta: number;
  gamma: number;
  /** Per calendar day, per share. */
  theta: number;
  /** Per 1 volatility point, per share. */
  vega: number;
}

const SQRT_2PI = 2.506628274631;
const DAYS_PER_YEAR = 365;

/** Standard normal density. */
export const normPdf = (x: number): number => Math.exp(-0.5 * x * x) / SQRT_2PI;

/** Standard normal CDF (Hart 1968 / West 2005, double precision). */
export function normCdf(z: number): number {
  const x = Math.abs(z);
  let c: number;
  if (x > 37) c = 0;
  else {
    const e = Math.exp(-0.5 * x * x);
    if (x < 7.07106781186547) {
      let b = 3.52624965998911e-2 * x + 0.700383064443688;
      b = b * x + 6.37396220353165;
      b = b * x + 33.912866078383;
      b = b * x + 112.079291497871;
      b = b * x + 221.213596169931;
      b = b * x + 220.206867912376;
      c = e * b;
      b = 8.83883476483184e-2 * x + 1.75566716318264;
      b = b * x + 16.064177579207;
      b = b * x + 86.7807322029461;
      b = b * x + 296.564248779674;
      b = b * x + 637.333633378831;
      b = b * x + 793.826512519948;
      b = b * x + 440.413735824752;
      c = c / b;
    } else {
      let b = x + 0.65;
      b = x + 4 / b;
      b = x + 3 / b;
      b = x + 2 / b;
      b = x + 1 / b;
      c = e / b / SQRT_2PI;
    }
  }
  return z > 0 ? 1 - c : c;
}

const intrinsic = (S: number, K: number, call: boolean): number =>
  call ? Math.max(S - K, 0) : Math.max(K - S, 0);

/** Option price per share; T <= 0 or vol <= 0 gives the intrinsic value. */
export function bsPrice({ S, K, T, vol, r, call }: BsInput): number {
  if (T > 0 && !(S > 0) && K > 0) return call ? 0 : K * Math.exp(-r * T);
  if (!(T > 0) || !(vol > 0) || !(S > 0) || !(K > 0)) return intrinsic(S, K, call);
  const sq = vol * Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + 0.5 * vol * vol) * T) / sq;
  const d2 = d1 - sq;
  const disc = K * Math.exp(-r * T);
  return call ? S * normCdf(d1) - disc * normCdf(d2) : disc * normCdf(-d2) - S * normCdf(-d1);
}

/** Greeks per share; T <= 0 or vol <= 0 gives those of the intrinsic (delta 0 or ±1, rest 0). */
export function bsGreeks({ S, K, T, vol, r, call }: BsInput): BsGreeks {
  if (!(T > 0) || !(vol > 0) || !(S > 0) || !(K > 0)) {
    const delta = call ? (S > K ? 1 : 0) : S < K ? -1 : 0;
    return { delta, gamma: 0, theta: 0, vega: 0 };
  }
  const rt = Math.sqrt(T);
  const sq = vol * rt;
  const d1 = (Math.log(S / K) + (r + 0.5 * vol * vol) * T) / sq;
  const d2 = d1 - sq;
  const pdf = normPdf(d1);
  const disc = K * Math.exp(-r * T);
  const decay = (-S * pdf * vol) / (2 * rt);
  const thetaYear = call ? decay - r * disc * normCdf(d2) : decay + r * disc * normCdf(-d2);
  return {
    delta: call ? normCdf(d1) : normCdf(d1) - 1,
    gamma: pdf / (S * sq),
    theta: thetaYear / DAYS_PER_YEAR,
    vega: (S * pdf * rt) / 100,
  };
}
