import { feed } from '../chart/feed';
import { toDailyCloses } from './barsPlan';
import { cachedCloses } from './fxHistory';

const DAY = { unit: 'day', count: 1 } as const;

/** Daily closes of `symbol` (latest `limit` bars), cached per UTC day and shared by the portfolio tabs. */
export const fetchDailyCloses = cachedCloses(async (symbol, limit) => {
  const res = await feed.getBars({ symbol, interval: DAY, limit });
  return toDailyCloses(res.bars);
});
