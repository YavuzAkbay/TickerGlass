/**
 * @tickerglass/portfolio: ledger (lots, cost basis, cash), valuation, time-weighted performance,
 * R-multiples and broker CSV mappers (docs/design/portfolio.md). Pure TS, no DOM.
 */
export * from './types';
export { computeLedger, cashEffect } from './ledger';
export type {
  ClosedLot,
  CostLayer,
  ForeignDividend,
  Ledger,
  LedgerFlow,
  LedgerIssue,
  LedgerIssueCode,
  LedgerTotals,
  OpenLot,
  Position,
  Realization,
} from './ledger';
export { historicalFxFromSeries } from './fxHistory';
export type { HistoricalFx } from './fxHistory';
export { valuate } from './valuate';
export type { CashRow, FxLookup, Valuation, ValuationRow, ValuationTotals } from './valuate';
export { performance } from './performance';
export type {
  PerformanceInput,
  PerformancePoint,
  PerformanceResult,
  PerformanceStats,
} from './performance';
export { closedLotsForTx, rMultiple } from './r';
export {
  HOLD_BUCKETS,
  NO_JOURNAL,
  NO_SETUP,
  OVER_LOSS_R,
  SMALL_SAMPLE,
  WEEKDAYS,
  computeJournalStats,
  holdBucket,
  weekdayKey,
} from './journalStats';
export type {
  Discipline,
  Extreme,
  GroupStats,
  JournalEntryLike,
  JournalScope,
  JournalStats,
  PlanState,
  Trade,
} from './journalStats';
export { detectBroker, parseBrokerCsv } from './csv';
export {
  detectDelimiter,
  fnv1a,
  hash64,
  inferDecimalSeparator,
  analyzeDecimal,
  parseCsv,
  parseDate,
  parseNumber,
} from './csv';
export type { DateOptions, DecimalAnalysis, Delimiter } from './csv';
export {
  MIN_RETURNS,
  closesSince,
  correlationMatrix,
  monthsBefore,
  pearson,
  periodicReturns,
  periodsPerYear,
  riskStats,
} from './risk';
export type { CorrelationResult, CumPoint, RiskStats } from './risk';
export {
  currentYield,
  forecast,
  incomeTotals,
  liveFallbackCount,
  rateResolver,
  receivedByPeriod,
  receivedBySymbol,
  withholdingRatios,
  yieldOnCost,
} from './income';
export type {
  DividendPoint,
  Forecast,
  ForecastHolding,
  ForecastMonth,
  IncomeAmounts,
  IncomeBucket,
  IncomeTotals,
  RateAt,
  Received,
  SymbolForecast,
} from './income';
export { rebalance } from './rebalance';
export type {
  LineStatus,
  RebalanceHolding,
  RebalanceInput,
  RebalanceLevel,
  RebalanceLine,
  RebalanceMode,
  RebalanceResult,
  RebalanceTrade,
} from './rebalance';
export {
  DEFAULT_TAX_YEAR_START,
  gainLines,
  gainYears,
  localIsoDay,
  summarizeGains,
  taxYearOf,
  termOf,
} from './gains';
export type {
  GainAmounts,
  GainFx,
  GainLine,
  GainsOptions,
  GainsSummary,
  SymbolGains,
  TaxYearStart,
  Term,
  TermSplit,
} from './gains';
