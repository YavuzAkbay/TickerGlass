/** Official statistics in the web app. Every number here is invented. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildTable, toCsv, type ExportInput } from '../chart/exportData';
import { footerText } from '../chart/screenshot';
import { parseTxt, SYMBOL_RE, formatTxt } from '../watchlist/model';
import { LAYOUT_SCHEMA_VERSION, parseLayoutState } from '../persist/layoutState';
import { createChartViewStore } from '../store/chartView';
import type { StatsOverview } from './api';
import { EconomicView } from './EconomicSection';
import { filterAreas, firstAreas, formatBytes, withArea } from './model';
import { SourceDetails } from './SourceLabel';
import { readingAt } from './reading';
import { aiSourceNote, sourceLine, sourceNote, type SeriesInfo } from './sources';
import { statsSymbolsIn } from './symbol';
import { isEmptyVolume } from './volume';

const TR = 'STATS:TR.PRODUCER';
const info: SeriesInfo = {
  symbol: TR,
  name: 'Türkiye · Producer prices',
  source: {
    id: 'eurostat',
    name: 'Eurostat',
    dataset: 'sts_inppd_m',
    datasetUrl: 'https://ec.europa.eu/data',
    licence: 'Free reuse',
    licenceUrl: 'https://ec.europa.eu/licence',
    unit: 'Index',
    form: 'index',
    decimals: 2,
    every: 'month',
    calculated: false,
    variants: [],
    statement: '',
    note: '',
    fetchedAt: null,
  },
};

const area = (code: string, name: string, enabled = false, aliases: string[] = []) => ({
  code,
  name,
  aliases,
  enabled,
  series: [
    { symbol: `STATS:${code}.PRODUCER`, name: 'Producer prices', source: 'eurostat', stored: 0 },
  ],
});

const overview = (over: Partial<StatsOverview> = {}): StatsOverview => ({
  areas: [area('DE', 'Germany', true), area('TR', 'Türkiye', false, ['Turkey'])],
  sources: [
    {
      id: 'eurostat',
      name: 'Eurostat',
      url: 'https://ec.europa.eu/eurostat',
      licence: 'Free reuse',
      licenceUrl: 'https://ec.europa.eu/licence',
      usedToday: 3,
      dailyCap: 200,
      lastSuccess: null,
      lastError: null,
      pausedUntil: null,
    },
  ],
  storage: { series: 1, values: 300, bytes: 18_000 },
  canEdit: true,
  ...over,
});

const view = (data: StatsOverview, query = '') =>
  renderToStaticMarkup(
    <EconomicView
      data={data}
      query={query}
      busy={false}
      error={null}
      onQuery={vi.fn()}
      onToggle={vi.fn()}
      onClear={vi.fn()}
      onOpen={vi.fn()}
    />,
  );

describe('STATS: symbols', () => {
  it('are found in symbols and expressions, once each', () => {
    expect(statsSymbolsIn(['AAPL', TR, `${TR}/STATS:DE.PRODUCER`])).toEqual([
      TR,
      'STATS:DE.PRODUCER',
    ]);
    expect(statsSymbolsIn(['BREADTH:SP500.ADV'])).toEqual([]);
  });

  it('are valid in watchlists and survive a text export and import', () => {
    expect(SYMBOL_RE.test(TR)).toBe(true);
    expect(SYMBOL_RE.test('STATS:TUR.PRODUCER')).toBe(false);
    const items = parseTxt(`NASDAQ:AAPL,${TR.toLowerCase()}`).items;
    expect(formatTxt(items)).toBe(`AAPL,${TR}`);
  });

  it('open as a line, and keep a type of their own once the user picks one', () => {
    const view = createChartViewStore({ symbol: 'AAPL', chartType: 'candles' });
    const go = (symbol: string) => {
      view.getState().setSymbol(symbol);
      return view.getState().chartType;
    };
    expect(go(TR)).toBe('line');
    expect(go('MSFT')).toBe('candles');
    go(TR);
    view.getState().set({ chartType: 'columns' });
    expect(go('STATS:DE.PRODUCER')).toBe('columns');
    expect(go('AAPL')).toBe('candles');
    expect(go(TR)).toBe('columns');
  });

  it('open as a line from a layout saved before they had their own type', () => {
    const slot = (chartSettings: object) =>
      parseLayoutState(
        {
          grid: { type: 'leaf', id: 'a' },
          charts: [{ id: 'a', chart: { symbol: TR, interval: '1D' }, chartSettings }],
        },
        LAYOUT_SCHEMA_VERSION,
      )?.charts[0]?.chartSettings;
    expect(slot({ chartType: 'candles' })).toMatchObject({
      chartType: 'line',
      otherChartType: 'candles',
    });
    // Candles picked on purpose since then stay.
    const picked = { chartType: 'candles', otherChartType: 'bars' };
    expect(slot(picked)).toMatchObject(picked);
  });
});

describe('the card of a statistic', () => {
  // Fourteen months from January 2025, with March 2025 not published.
  const points = Array.from({ length: 14 }, (_, i) => ({
    time: Date.UTC(2025, i, 1) / 1000,
    value: 100 + i,
  })).filter((_, i) => i !== 2);
  const at = (i: number) => points[i] ?? null;
  const index = { form: 'index' as const, digits: 2, every: 'month' as const };

  it('shows the value, the change since the one before and over a year', () => {
    expect(readingAt(at, 12, index)).toEqual({
      value: '113.00',
      period: 'Feb 2026',
      change: { text: '+1.00 (+0.9%)', dir: 1, since: 'Jan 2026' },
      year: '+11.9%',
    });
  });

  it('names the month it really compares with, and leaves out what is not there', () => {
    expect(readingAt(at, 2, index)).toMatchObject({ change: { since: 'Feb 2025' }, year: null });
    expect(readingAt(at, 0, index)).toMatchObject({ change: null, year: null });
    expect(readingAt(at, -1, index)).toBeNull();
  });

  it('changes percentages by points, and names quarters', () => {
    const r = readingAt(at, 12, { form: 'percent', digits: 1, every: 'quarter' });
    expect(r).toMatchObject({ value: '113.0%', period: 'Q1 2026', year: '+12.0 pp' });
    expect(r?.change?.text).toBe('+1.0 pp');
  });

  it('shows balances as plain differences, also around zero', () => {
    const balance = [-1200, 0, 2500].map((value, i) => ({
      time: Date.UTC(2026, i, 1) / 1000,
      value,
    }));
    const read = (i: number) =>
      readingAt((k) => balance[k] ?? null, i, {
        form: 'money',
        digits: 0,
        every: 'month' as const,
      });
    expect(read(0)?.value).toBe('\u22121,200');
    expect(read(1)?.change?.text).toBe('+1,200');
    expect(read(2)?.change?.text).toBe('+2,500');
  });
});

describe('the source is always named', () => {
  it('in the line under a chart, even before the server has answered', () => {
    expect(sourceLine(['AAPL'], {})).toBeNull();
    expect(sourceLine([TR], {})).toBe('Source: official statistics agency');
    expect(sourceLine(['AAPL', TR], { [TR]: info })).toBe('Source: Eurostat');
  });

  it('with the notice its licence asks for, in exported files', () => {
    const noticed = { ...info, source: { ...info.source, statement: 'As is.' } };
    expect(sourceNote([TR, `${TR}*2`], { [TR]: noticed })).toBe('Source: Eurostat. As is.');
    expect(sourceNote([TR], { [TR]: info })).toBe('Source: Eurostat');
    expect(sourceNote(['AAPL'], {})).toBeNull();
  });

  it('as TickerGlass for numbers no agency published', () => {
    const yoy = `${TR}.YOY`;
    const made = { ...info, symbol: yoy, source: { ...info.source, calculated: true } };
    const infos = { [TR]: info, [yoy]: made };
    expect(sourceLine([yoy], infos)).toBe('Calculated by TickerGlass from Eurostat data');
    expect(sourceLine([TR, yoy], infos)).toBe(
      'Source: Eurostat. Calculated by TickerGlass from Eurostat data',
    );
  });

  it('to a language model, with what the series is', () => {
    const note = aiSourceNote([TR], { [TR]: info });
    expect(note).toContain('Türkiye · Producer prices (Index). Source: Eurostat');
    expect(aiSourceNote(['AAPL'], {})).toBeNull();
  });

  it('in the screenshot footer', () => {
    const at = new Date(Date.UTC(2026, 0, 2));
    const charts = [{ symbol: TR, interval: '1M' }];
    expect(footerText(charts, at, 'Source: Eurostat')).toMatch(/UTC {2}· {2}Source: Eurostat$/);
    expect(footerText(charts, at)).toMatch(/UTC$/);
  });

  it('in the last row of an export', () => {
    const one = new Float64Array([1]);
    const input: ExportInput = {
      time: new Float64Array([0]),
      open: one,
      high: one,
      low: one,
      close: one,
      volume: one,
      studies: [],
    };
    const table = { ...buildTable(input), source: 'Source: Eurostat' };
    const lines = toCsv(table, () => 'day').split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe('Source: Eurostat');
  });

  it('with its licence and no endorsement, in text only', () => {
    const html = renderToStaticMarkup(<SourceDetails infos={[info]} />);
    expect(html).toContain('https://ec.europa.eu/licence');
    expect(html).toContain('not affiliated with or endorsed by');
    expect(html).not.toMatch(/<img|<svg/);
  });
});

describe('the Volume indicator', () => {
  it('is hidden under a statistic only, unless it has its own pane', () => {
    const vol = { type: 'volume', placement: 'main' };
    expect(isEmptyVolume(TR, vol)).toBe(true);
    expect(isEmptyVolume('AAPL', vol)).toBe(false);
    expect(isEmptyVolume(TR, { ...vol, placement: 'own' })).toBe(false);
    expect(isEmptyVolume(TR, { type: 'sma', placement: 'main' })).toBe(false);
  });
});

describe('Economic data settings', () => {
  it('says that the BLS terms bind whoever turns the United States on', () => {
    const us = overview({ areas: [area('US', 'United States')] });
    expect(view(us)).toContain('https://www.bls.gov/developers/termsOfService.htm');
    expect(view(overview())).not.toContain('bls.gov');
  });

  it('finds countries by name without accents, other name or code', () => {
    const { areas } = overview();
    for (const q of ['turkiye', 'TURKEY', 'tr']) expect(filterAreas(areas, q)[0]?.code).toBe('TR');
    expect(filterAreas(areas, '')).toHaveLength(2);
    expect(filterAreas(areas, 'zz')).toEqual([]);
  });

  it('switches one country and keeps the others', () => {
    const { areas } = overview();
    expect(withArea(areas, 'TR', true)).toEqual(['DE', 'TR']);
    expect(withArea(areas, 'DE', false)).toEqual([]);
  });

  it('shows the countries, storage, requests and that no agency endorses the app', () => {
    const html = view(overview());
    expect(html).toContain('Countries (1 on)');
    expect(html).toContain('About 18 KB on this server');
    expect(html).toContain('3 of 200 requests today');
    expect(html).toContain('not affiliated with or endorsed by');
    expect(view(overview(), 'nowhere')).toContain('No country matches.');
  });

  it('is read-only for others than administrators', () => {
    const html = view(overview({ canEdit: false }));
    expect(html).toContain('Only administrators can change the countries.');
    expect(html).not.toContain('Delete downloads');
    expect(html.match(/<input[^>]*role="switch"[^>]*>/g)).toHaveLength(2);
    expect(html.match(/<input[^>]*role="switch"[^>]*disabled/g)).toHaveLength(2);
  });

  it('lists what is on first, and the rest behind a button or a search', () => {
    const codes = ['AT', 'BE', 'CH', 'DE', 'ES', 'FI', 'FR', 'IT', 'NL', 'TR'];
    const areas = codes.map((c) => area(c, `Country ${c}`, c === 'TR'));
    expect(firstAreas(areas)).toEqual(['TR', ...codes.slice(0, 7)]);
    const html = view(overview({ areas }));
    expect(html).toContain('Country TR');
    expect(html).not.toContain('Country NL');
    expect(html).toContain('Show all 10 countries');
    expect(view(overview({ areas }), 'country nl')).toContain('Country NL');
    expect(view(overview())).not.toContain('Show all');
  });

  it('formats sizes', () => {
    expect([0, 10, 18_000, 3_000_000].map(formatBytes)).toEqual([
      '0 KB',
      '1 KB',
      '18 KB',
      '2.9 MB',
    ]);
  });
});
