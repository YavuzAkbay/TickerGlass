import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewView, symbolsHash } from './WatchlistReviewDialog';

const brief = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('../ai/BriefCard', () => ({
  BriefCard: (p: Record<string, unknown>) => {
    brief.props = p;
    return <div data-testid="brief-card" />;
  },
}));

const data = {
  quotes: { AAPL: { last: 190, changePercent: 1.5 } },
  snapshot: { AAPL: { perf1m: 4, sector: 'Technology' } },
  at: new Date('2026-12-18T10:00:00Z'),
};

beforeEach(() => {
  brief.props = null;
});

describe('symbolsHash', () => {
  it('ignores order and differs by content', () => {
    expect(symbolsHash(['A', 'B'])).toBe(symbolsHash(['B', 'A']));
    expect(symbolsHash(['A', 'B'])).not.toBe(symbolsHash(['A', 'C']));
  });
});

describe('ReviewView', () => {
  it('shows the empty note without symbols', () => {
    const html = renderToStaticMarkup(<ReviewView title="X" symbols={[]} data={null} />);
    expect(html).toContain('wl-review-empty');
    expect(brief.props).toBeNull();
  });

  it('shows the count and a loading state before the data arrives', () => {
    const html = renderToStaticMarkup(
      <ReviewView title="X" symbols={['AAPL', 'MSFT']} data={null} />,
    );
    expect(html).toContain('2 symbols');
    expect(html).toContain('Loading the numbers');
    expect(html).not.toContain('wl-review-toggle');
    expect(brief.props).toBeNull();
  });

  it('passes the brief and reset key to the card once loaded', () => {
    const html = renderToStaticMarkup(<ReviewView title="Tech" symbols={['AAPL']} data={data} />);
    expect(html).toContain('wl-review-toggle');
    expect(html).toContain('Show data');
    expect(html).not.toContain('wl-review-data"');
    expect(brief.props).toMatchObject({
      purpose: 'watchlist',
      question: 'Review this watchlist.',
      resetKey: `Tech|${symbolsHash(['AAPL'])}`,
      testIdPrefix: 'wl-review-ai',
    });
    expect(String(brief.props?.brief)).toContain('Watchlist: Tech');
    expect(String(brief.props?.brief)).toContain('AAPL');
  });

  it('uses the meta for section tags in the data text', () => {
    const html = renderToStaticMarkup(
      <ReviewView
        title="Tech"
        symbols={['AAPL']}
        data={data}
        meta={{ AAPL: { section: 'Core' } }}
        initialShowData
      />,
    );
    expect(html).toContain('AAPL [Core]');
  });

  it('shows the data text when toggled on', () => {
    const html = renderToStaticMarkup(
      <ReviewView title="Tech" symbols={['AAPL']} data={data} initialShowData />,
    );
    expect(html).toContain('data-testid="wl-review-data"');
    expect(html).toContain('Technology');
    expect(html).toContain('Hide data');
  });
});
