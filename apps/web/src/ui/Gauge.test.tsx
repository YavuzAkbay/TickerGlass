import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DivergingBar } from './DivergingBar';
import { Gauge, gaugePosition } from './Gauge';
import { linePath, valueRange } from './LineChart';

describe('gaugePosition', () => {
  it('maps the range to 0..100 and clamps outside it', () => {
    expect(gaugePosition(15, 10, 20)).toBe(50);
    expect(gaugePosition(5, 10, 20)).toBe(0);
    expect(gaugePosition(25, 10, 20)).toBe(100);
  });
  it('centres an empty range', () => expect(gaugePosition(3, 3, 3)).toBe(50));
});

describe('Gauge', () => {
  it('draws the lens, the mark and the dots, and reads as one image', () => {
    const html = renderToStaticMarkup(
      <Gauge lo={0} hi={10} value={4} mark={5} dots={[{ value: 1, label: 'A' }]} label="P/E 4" />,
    );
    expect(html).toContain('aria-label="P/E 4"');
    expect(html).toContain('left:40%');
    expect(html).toContain('left:50%');
    expect(html).toContain('left:10%');
  });
  it('has no lens without a value', () =>
    expect(renderToStaticMarkup(<Gauge lo={0} hi={1} value={null} label="none" />)).not.toContain(
      'sx-gauge-lens',
    ));
});

describe('DivergingBar', () => {
  it('grows right for gains and left for losses, half the track at the maximum', () => {
    expect(renderToStaticMarkup(<DivergingBar value={2} max={2} />)).toContain(
      'left:50%;width:50%',
    );
    expect(renderToStaticMarkup(<DivergingBar value={-1} max={2} />)).toContain(
      'right:50%;width:25%',
    );
  });
});

describe('LineChart helpers', () => {
  it('ranges over every series, ignoring gaps', () =>
    expect(valueRange([[1, null, 5], [3]])).toEqual([1, 5]));
  it('has no range without values', () => expect(valueRange([[null]])).toBeNull());
  it('restarts the path after a gap', () =>
    expect(
      linePath(
        [1, null, 2, 3],
        (i) => i,
        (v) => v,
      ),
    ).toBe('M0 1M2 2L3 3'));
});
