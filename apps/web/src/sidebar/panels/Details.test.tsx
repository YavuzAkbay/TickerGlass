import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const view = vi.hoisted(() => ({ symbol: '' }));
vi.mock('../../store/chartView', async (orig) => ({
  ...(await orig<typeof import('../../store/chartView')>()),
  useChartView: (sel: (s: typeof view) => unknown) => sel(view),
}));

import { Details } from './Details';

const render = (symbol: string) => {
  view.symbol = symbol;
  return renderToStaticMarkup(<Details />);
};

describe('Details performance', () => {
  it('is shown for a traded symbol and not for an economic series', () => {
    expect(render('AAPL')).toContain('Performance');
    const stats = render('STATS:EUROSTAT:UNEMPLOYMENT');
    expect(stats).toContain('Key stats');
    expect(stats).not.toContain('Performance');
  });
});
