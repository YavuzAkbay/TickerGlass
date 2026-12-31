import { randomFlow } from '../../src/test-utils';
import type { GroupFixtures } from './types';

// Single-exchange history, then six exchanges, with a gap bar now and then.
const flow = randomFlow(400, 3, 250);

/**
 * incremental.test.ts overrides for the volume group (batch B5), keyed by
 * indicator id; ids without an entry use the defaults (see ./types).
 */
export const VOLUME_GROUP_FIXTURES: GroupFixtures = {
  // The default 400 15m bars span ~4 sessions: compare with the previous 2.
  'tod-relative-volume': { context: { intervalSeconds: 900 }, inputs: { length: 2 } },
  'volume-delta': { flow },
  cvd: { flow },
  // Computes nothing: the engine draws from the host's price levels.
  footprint: { noValues: true },
};
