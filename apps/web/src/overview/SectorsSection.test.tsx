import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DivergingBar } from '../ui/DivergingBar';
import { PeriodToggle } from './SectorsSection';

describe('PeriodToggle', () => {
  it('renders the four periods and marks the selected one', () => {
    const html = renderToStaticMarkup(<PeriodToggle value="1W" onChange={() => undefined} />);
    for (const p of ['1D', '1W', '1M', 'YTD'])
      expect(html).toContain(`data-testid="ov-period-${p}"`);
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="ov-period-1W"/);
    expect((html.match(/aria-pressed="true"/g) ?? []).length).toBe(1);
  });
});

describe('sector bars', () => {
  const bar = (value: number, max: number) =>
    renderToStaticMarkup(<DivergingBar value={value} max={max} />);

  it('grows from the centre, right for a gain and left for a loss, at most half the track', () => {
    expect(bar(-3, 3)).toContain('class="down" style="right:50%;width:50%"');
    expect(bar(1.5, 3)).toContain('class="up" style="left:50%;width:25%"');
    expect(bar(9, 3)).toContain('width:50%');
    expect(bar(1, 0)).toContain('width:0%');
  });
});
