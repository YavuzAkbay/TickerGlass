import { randomBars } from '../../src/test-utils';
import type { GroupFixtures } from './types';

/**
 * incremental.test.ts overrides for the volatility group (batch B4), keyed by
 * indicator id; ids without an entry use the defaults (see ./types).
 */
export const VOLATILITY_FIXTURES: GroupFixtures = {
  // The annualisation factor depends on the bar interval: run it on daily bars.
  // Draws a cone from the host's options term structure, no per-bar values.
  'expected-move-cone': {
    noValues: true,
    context: {
      options: {
        asOf: 1_700_000_000,
        spot: 100,
        horizonDays: 90,
        expiries: [
          { t: 1_700_400_000, days: 0.3, iv: 0.3 },
          { t: 1_700_900_000, days: 6, iv: 0.27 },
          { t: 1_702_000_000, days: 19, iv: 0.25 },
          { t: 1_704_000_000, days: 42, iv: 0.24 },
          { t: 1_709_000_000, days: 100, iv: 0.22 },
        ],
      },
    },
  },
  hv: { bars: randomBars(400, 3, 1_546_387_200, 86_400), context: { intervalSeconds: 86_400 } },
};
