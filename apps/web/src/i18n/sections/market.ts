/** Messages of the redesigned market section, merged into the English catalog (`i18n/en.ts`). */
export const marketMessages = {
  'mkt.rrg.options': 'Options',
  'mkt.title': 'Market',
  'mkt.sectors': 'Sectors',
  'mkt.allSectors': 'All sectors',
  'mkt.removeSector': 'Show all sectors (now {sector})',
  'mkt.sectorHint':
    'Pick a sector to narrow the map and movers. Breadth always covers the whole universe.',
  'mkt.openSector': 'Open {symbol} on chart',
  'mkt.topByCap': 'Top {n} by market cap',
  'mkt.movers': 'Movers',
  'mkt.kind.leaders': 'Gainers and losers',
  'mkt.uni.page': 'Same as page',
  'mkt.movers.none': 'Nothing rose or fell in this period.',
  'mkt.movers.asOf': 'Ranked at the {date} close. Prices are live.',
  'mkt.movers.leadersAsOf': 'Changes are up to the {date} close. Prices are live.',
  'mkt.movers.stocksOnly': 'The sector filter applies to stocks only.',
  'mkt.breadth': 'Breadth',
  'mkt.breadth.scope': 'Covers the whole universe, not only {sector}.',
  'mkt.breadth.trend': 'Stocks above their 50-day average',
} satisfies Record<string, string>;
