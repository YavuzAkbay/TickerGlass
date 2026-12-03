import { defineIndicator } from '../registry';

/** Calendar days of listed expiries each `horizon` option loads and draws. */
const HORIZON_DAYS = { '1w': 7, '2w': 14, '1m': 30, '3m': 90 } as const;

/** Expiry-day floor so a same-day expiry still shows a cone (a quarter of a day). */
const MIN_DAYS = 0.25;

/**
 * Options Expected Move: the one-sigma range the listed options imply, drawn as
 * a cone right of the last bar. One point per listed expiry within the horizon,
 * at the expiry's time: spot +- spot * iv * sqrt(days / 365) * sigma with the
 * expiry's at-the-money implied volatility. The cone starts at the last close.
 * Needs the symbol's options data from the host (`usesOptions`), so it is not
 * available to alerts or scripts.
 */
export const EXPECTED_MOVE_CONE = defineIndicator({
  id: 'expected-move-cone',
  name: 'Options Expected Move',
  shortName: 'OEM',
  description:
    'Price range the listed options imply: a cone right of the last bar with one point per option expiry, from at-the-money implied volatility. Draws into the future, so zoom out on intraday charts.',
  category: 'volatility',
  keywords: ['oem', 'expected move', 'options', 'implied volatility', 'iv', 'cone', 'straddle'],
  overlay: true,
  titleInParens: true,
  usesOptions: true,
  optionsHorizonDays: (inputs) => HORIZON_DAYS[inputs.horizon],
  inputs: {
    mode: {
      kind: 'enum',
      label: 'Mode',
      default: 'listed',
      options: ['listed'],
      optionLabels: { listed: 'Listed expirations' },
    },
    horizon: {
      kind: 'enum',
      label: 'Horizon',
      default: '1m',
      options: ['1w', '2w', '1m', '3m'],
      optionLabels: { '1w': '1 week', '2w': '2 weeks', '1m': '1 month', '3m': '3 months' },
    },
    sigma: { kind: 'float', label: 'Standard deviations', default: 1, min: 0.1, max: 5, step: 0.1 },
    showMarkers: { kind: 'bool', label: 'Show markers', default: true, hideInTitle: true },
    showFill: { kind: 'bool', label: 'Show fill', default: true, hideInTitle: true },
  },
  outputs: [
    {
      type: 'cone',
      id: 'cone',
      title: 'Expected move',
      upperColor: '#2962FF',
      lowerColor: '#F23645',
      lineWidth: 1,
      showMarkers: (inputs) => inputs.showMarkers,
      showFill: (inputs) => inputs.showFill,
    },
  ],
  setup({ inputs }) {
    const horizon = HORIZON_DAYS[inputs.horizon];
    return (c) => {
      if (!c.isLast) return;
      const options = c.env.options;
      if (!options) throw new Error('No listed options');
      if (!options.expiries.length)
        throw new Error(options.skipped ? 'No usable implied volatility' : 'No listed options');
      const spot = c.close[c.i]!;
      if (!(spot > 0)) return;
      // Within the horizon, or the nearest expiry alone when it is further out.
      const within = options.expiries.filter((e) => e.days <= horizon);
      const used = within.length ? within : options.expiries.slice(0, 1);
      c.setCone('cone', {
        spot,
        points: used.map((e) => {
          const move = spot * e.iv * Math.sqrt(Math.max(e.days, MIN_DAYS) / 365) * inputs.sigma;
          return { t: e.t, upper: spot + move, lower: Math.max(0, spot - move) };
        }),
      });
    };
  },
});
