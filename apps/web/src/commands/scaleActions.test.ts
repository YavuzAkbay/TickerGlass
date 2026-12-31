import type { Chart } from '@tickerglass/engine';
import { beforeEach, describe, expect, it } from 'vitest';
import { useHistory } from './history';
import { togglePriceOnly } from './scaleActions';

function fakeChart() {
  const ps = { mode: 'linear', autoScale: false, invert: false, priceOnly: false };
  const chart = {
    getState: () => ({ panes: [{ id: 'main', priceScale: { ...ps } }] }),
    // Like the engine: a mode change turns auto scale on.
    setPriceScaleMode: (_: string, mode: string) => Object.assign(ps, { mode, autoScale: true }),
    setInvertScale: (_: string, invert: boolean) => Object.assign(ps, { invert }),
    setAutoScale: (_: string, autoScale: boolean) => Object.assign(ps, { autoScale }),
    setPriceOnly: (_: string, priceOnly: boolean) => Object.assign(ps, { priceOnly }),
  };
  return { ps, chart: chart as unknown as Chart };
}

describe('togglePriceOnly', () => {
  beforeEach(() => useHistory.getState().clear());

  it('turns auto scale on with it, and undo restores both', () => {
    const { ps, chart } = fakeChart();
    togglePriceOnly(chart);
    expect(ps).toMatchObject({ priceOnly: true, autoScale: true });
    useHistory.getState().undo();
    expect(ps).toMatchObject({ priceOnly: false, autoScale: false });
    useHistory.getState().redo();
    expect(ps).toMatchObject({ priceOnly: true, autoScale: true });
  });

  it('leaves auto scale alone when turned off', () => {
    const { ps, chart } = fakeChart();
    togglePriceOnly(chart);
    togglePriceOnly(chart);
    expect(ps).toMatchObject({ priceOnly: false, autoScale: true });
  });
});
