import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RrgChart, type ChartSeries } from './RrgChart';

const series: ChartSeries[] = [
  {
    symbol: 'XLK',
    color: 'hsl(232 70% 72%)',
    points: [
      { t: 1_767_571_200, ratio: 99, mom: 98.5 },
      { t: 1_768_176_000, ratio: 101.2, mom: 100.4 },
    ],
  },
  { symbol: 'XLE', color: 'red', points: [{ t: 1_768_176_000, ratio: 97, mom: 102 }] },
];
const noop = () => undefined;

describe('RrgChart', () => {
  it('draws a head per symbol with a tooltip, the four quadrant labels and tail dots', () => {
    const html = renderToStaticMarkup(
      <RrgChart series={series} focus={null} onFocus={noop} onOpen={noop} />,
    );
    for (const q of ['Leading', 'Weakening', 'Lagging', 'Improving']) expect(html).toContain(q);
    expect(html).toContain('data-testid="rrg-head-XLK"');
    expect(html).toContain('data-testid="rrg-head-XLE"');
    expect(html).toContain('XLK: RS-Ratio 101.20, RS-Momentum 100.40, Leading, 2026-01-12');
    expect(html).toContain('Improving, 2026-01-12');
    // Tail dot of XLK carries its own tooltip.
    expect(html).toContain('XLK: RS-Ratio 99.00, RS-Momentum 98.50, Lagging');
  });
  it('focus uses iris on that symbol and dims the others', () => {
    const html = renderToStaticMarkup(
      <RrgChart series={series} focus="XLK" onFocus={noop} onOpen={noop} />,
    );
    expect(html).toContain('stroke="var(--accent)"');
    expect(html).toMatch(/rrg-series dim"[^>]*data-testid="rrg-series-XLE"/);
  });
  it('never uses the price-direction colours', () => {
    const html = renderToStaticMarkup(
      <RrgChart series={series} focus={null} onFocus={noop} onOpen={noop} />,
    );
    expect(html).not.toContain('--up');
    expect(html).not.toContain('--down');
  });
  it('labels a week-to-date head, adds a tail summary and dashes long-list tails', () => {
    const html = renderToStaticMarkup(
      <RrgChart
        series={[{ ...series[0]!, partial: true, dash: '4 3' }]}
        focus={null}
        onFocus={noop}
        onOpen={noop}
      />,
    );
    expect(html).toContain('2026-01-12, week to date');
    expect(html).not.toContain('2026-01-05, week to date');
    expect(html).toContain('<desc>1 periods ago Lagging, now Leading</desc>');
    expect(html).toContain('stroke-dasharray="4 3"');
  });
  it('draws round tick labels including 100', () => {
    const html = renderToStaticMarkup(
      <RrgChart series={series} focus={null} onFocus={noop} onOpen={noop} />,
    );
    expect(html).toMatch(/class="rrg-tick">100(\.0)?</);
  });
});
