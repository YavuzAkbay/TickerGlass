import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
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
