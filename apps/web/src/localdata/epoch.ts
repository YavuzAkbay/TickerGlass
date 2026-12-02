/**
 * Counts changes of imported data in this tab. Compare overlays and indicator series add it
 * to their data epoch, so bars fetched before an import or delete are fetched again.
 */
let epoch = 0;

export const localDataEpoch = (): number => epoch;

export function bumpLocalDataEpoch(): void {
  epoch++;
}
