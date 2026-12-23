import {
  DEFAULT_TAX_YEAR_START,
  gainLines,
  gainYears,
  summarizeGains,
  type HistoricalFx,
  type Ledger,
  type Valuation,
} from '@tickerglass/portfolio';
import { ChevronRight, Download, Receipt } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Portfolio } from '../api/portfolio';
import { useT } from '../i18n';
import { downloadBlob } from '../persist/layouts';
import { formatLocale } from '../sidebar/format';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Reveal } from '../ui/Reveal';
import { toast } from '../ui/Toast';
import { fmtMoney, fmtMoneySigned, fmtQty, moneyDigits, tone } from './fmt';
import { gainsCsv, gainsCsvFilename } from './gainsCsv';
import type { FxHistoryState } from './useValuation';
import { maxDayOf, TERM_SPLITS, usePortfolio } from './store';

function Stat({ label, value, cls = '' }: { label: string; value: string; cls?: string }) {
  return (
    <div className="pf-stat">
      <span className="pf-stat-label">{label}</span>
      <span className={`pf-stat-value pf-money ${cls}`}>{value}</span>
    </div>
  );
}

/** A day-of-month field: commits on blur or Enter, Escape puts the saved value back. */
function DayInput({
  label,
  value,
  max,
  onCommit,
}: {
  label: string;
  value: number;
  max: number;
  onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft.trim() !== '') {
      const n = Number(draft);
      if (Number.isInteger(n) && n >= 1 && n <= max) onCommit(n);
    }
    setDraft(null);
  };
  return (
    <input
      type="number"
      className="io-input pf-gains-day"
      aria-label={label}
      min={1}
      max={max}
      step={1}
      inputMode="numeric"
      value={draft ?? String(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') setDraft(null);
      }}
    />
  );
}

interface Props {
  portfolio: Portfolio;
  ledger: Ledger;
  valuation: Valuation;
  fx: HistoricalFx | undefined;
  fxState: FxHistoryState;
}

/**
 * Realized gains per tax year from the ledger's cost slices (FIFO or average cost), short vs long
 * term, with a CSV export. Informational only, not tax advice.
 */
export function GainsSection({ portfolio, ledger, valuation, fx, fxState }: Props) {
  const t = useT();
  const yearPref = usePortfolio((s) => s.gainsYear);
  const startMonth = usePortfolio((s) => s.gainsStartMonth);
  const startDay = usePortfolio((s) => s.gainsStartDay);
  const termSplit = usePortfolio((s) => s.termSplit);
  const [lotsOpen, setLotsOpen] = useState(false);
  const base = portfolio.baseCurrency;

  const live = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of valuation.rows) if (r.fxRate !== null) m.set(r.currency, r.fxRate);
    for (const c of valuation.cash) if (c.fxRate !== null) m.set(c.currency, c.fxRate);
    return (ccy: string) => (ccy === base ? 1 : m.get(ccy));
  }, [valuation.rows, valuation.cash, base]);

  const all = useMemo(
    () =>
      gainLines(ledger.realizations, {
        base,
        historical: fx,
        live,
        termSplit,
        taxYearStart: { month: startMonth, day: startDay },
      }),
    [ledger.realizations, base, fx, live, termSplit, startMonth, startDay],
  );
  const years = useMemo(() => gainYears(all), [all]);
  const year = yearPref !== null && years.includes(yearPref) ? yearPref : (years[0] ?? null);
  const lines = useMemo(() => all.filter((l) => l.taxYear === year), [all, year]);
  const sum = useMemo(() => summarizeGains(lines), [lines]);

  // Shorts and currency clashes are left out; an oversell only reports the part that was held.
  const notIncluded = ledger.issues.filter(
    (i) => i.code === 'noPosition' || i.code === 'currencyMismatch' || i.code === 'oversell',
  ).length;
  const multiCcy = new Set(all.map((l) => l.currency)).size > 1;
  const fxLoading = fxState === 'loading' && all.some((l) => l.currency !== base);

  if (year === null)
    return (
      <>
        <PanelEmpty
          icon={Receipt}
          title={t('portfolio.gains.empty.title')}
          text={t('portfolio.gains.empty.text')}
        />
        {notIncluded > 0 ? (
          <p className="pf-muted pf-note">
            {t('portfolio.gains.notIncluded', { n: String(notIncluded) })}
          </p>
        ) : null}
      </>
    );

  const set = usePortfolio.getState().set;
  const yearLabel = (y: number): string =>
    startMonth === 1 && startDay === 1
      ? String(y)
      : `${y}/${String((y + 1) % 100).padStart(2, '0')}`;
  const money = (v: number) => fmtMoney(v, base);
  const signed = (v: number) => fmtMoneySigned(v, base);
  const digits = moneyDigits(base);
  const monthName = (m: number) =>
    new Date(2024, m - 1, 1).toLocaleDateString(formatLocale(), { month: 'long' });
  const currencies = Object.keys(sum.byCurrency).sort();
  const foreign = currencies.filter((c) => c !== base);
  const csvName = gainsCsvFilename(portfolio.name, yearLabel(year).replace('/', '-'));

  const exportCsv = async () => {
    const blob = new Blob(['﻿' + gainsCsv(lines)], { type: 'text/csv;charset=utf-8' });
    const result = await downloadBlob(blob, csvName);
    if (result === 'saved')
      toast(t('portfolio.gains.exported', { n: String(lines.length) }), 'success');
  };

  return (
    <div className="pf-gains">
      <div className="pf-gains-bar">
        <select
          className="io-input pf-sel"
          aria-label={t('portfolio.gains.year')}
          value={year}
          onChange={(e) => set({ gainsYear: Number(e.target.value) })}
        >
          {years.map((y) => (
            <option key={y} value={y}>
              {yearLabel(y)}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="io-btn pf-btn"
          disabled={fxLoading}
          onClick={() => void exportCsv()}
        >
          <Download size={13} aria-hidden="true" />
          {t('portfolio.gains.export')}
        </button>
      </div>

      <Reveal open={fxLoading}>
        <p className="pf-muted pf-note" data-testid="gains-fx-loading">
          {t('portfolio.gains.fxLoading')}
        </p>
      </Reveal>
      <div className="pf-stats" data-testid="gains-totals">
        <Stat label={t('portfolio.gains.proceeds')} value={money(sum.base.proceeds)} />
        <Stat label={t('portfolio.gains.cost')} value={money(sum.base.cost)} />
        <Stat
          label={t('portfolio.gains.gain')}
          value={signed(sum.base.gain)}
          cls={tone(sum.base.gain, digits)}
        />
        <Stat
          label={t('portfolio.gains.sales')}
          value={String(new Set(lines.map((l) => l.txId)).size)}
        />
        {termSplit === '1y' ? (
          <>
            <Stat
              label={t('portfolio.gains.short')}
              value={signed(sum.base.short)}
              cls={tone(sum.base.short, digits)}
            />
            <Stat
              label={t('portfolio.gains.long')}
              value={signed(sum.base.long)}
              cls={tone(sum.base.long, digits)}
            />
          </>
        ) : null}
      </div>
      {foreign.length ? (
        <p className="pf-muted pf-note pf-money">
          {t('portfolio.gains.ownCcy', {
            list: currencies
              .map((c) => `${c} ${fmtMoneySigned(sum.byCurrency[c]!.gain, c)}`)
              .join(' · '),
          })}
        </p>
      ) : null}
      {sum.liveFx > 0 ? (
        <p className="pf-muted pf-note" data-testid="gains-live">
          {t('portfolio.gains.liveRate', { n: String(sum.liveFx) })}
        </p>
      ) : null}
      {sum.missingFx > 0 ? (
        <p className="pf-muted pf-note" data-testid="gains-missing">
          {t('portfolio.gains.missingFx', { n: String(sum.missingFx) })}
        </p>
      ) : null}
      {notIncluded > 0 ? (
        <p className="pf-muted pf-note" data-testid="gains-issues">
          {t('portfolio.gains.notIncluded', { n: String(notIncluded) })}
        </p>
      ) : null}

      <div className="pf-section">{t('portfolio.gains.bySymbol')}</div>
      <table className="pf-inc-table">
        <thead>
          <tr>
            <th scope="col">{t('portfolio.income.col.symbol')}</th>
            <th scope="col">{t('portfolio.gains.col.proceeds')}</th>
            {multiCcy ? null : <th scope="col">{t('portfolio.gains.col.cost')}</th>}
            <th scope="col">{t('portfolio.gains.col.gain')}</th>
            {multiCcy ? <th scope="col">{t('portfolio.gains.col.gainBase')}</th> : null}
          </tr>
        </thead>
        <tbody>
          {sum.bySymbol.map((s) => (
            <tr key={s.symbol}>
              <th scope="row">{s.symbol}</th>
              <td className="pf-money">{fmtMoney(s.proceeds, s.currency)}</td>
              {multiCcy ? null : <td className="pf-money">{fmtMoney(s.cost, s.currency)}</td>}
              <td className={`pf-money ${tone(s.gain, moneyDigits(s.currency))}`}>
                {fmtMoneySigned(s.gain, s.currency)}
              </td>
              {multiCcy ? (
                <td className={`pf-money ${tone(s.gainBase, digits)}`}>
                  {s.gainBase === null ? '–' : signed(s.gainBase)}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>

      <button
        type="button"
        className="pf-section pf-disclosure"
        aria-expanded={lotsOpen}
        onClick={() => setLotsOpen(!lotsOpen)}
      >
        <ChevronRight size={13} aria-hidden="true" />
        {t('portfolio.gains.lots', { n: String(lines.length) })}
      </button>
      <Reveal open={lotsOpen}>
        <table className="pf-inc-table" data-testid="gains-lots">
          <thead>
            <tr>
              <th scope="col">{t('portfolio.income.col.symbol')}</th>
              <th scope="col">{t('portfolio.gains.col.acquired')}</th>
              <th scope="col">{t('portfolio.gains.col.sold')}</th>
              <th scope="col">{t('portfolio.gains.col.gain')}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={`${l.txId}-${i}`}>
                <th scope="row" title={`${fmtQty(l.quantity)} ${l.symbol}`}>
                  {l.symbol}
                  <span className="pf-gains-sub">
                    {t(
                      l.term === 'none' ? 'portfolio.gains.lotQty' : 'portfolio.gains.lotQtyTerm',
                      {
                        qty: fmtQty(l.quantity),
                        term: l.term === 'none' ? '' : t(`portfolio.gains.term.${l.term}`),
                      },
                    )}
                  </span>
                </th>
                <td>{l.acquiredDay}</td>
                <td>{l.soldDay}</td>
                <td className={`pf-money ${tone(l.gain, moneyDigits(l.currency))}`}>
                  {fmtMoneySigned(l.gain, l.currency)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Reveal>

      <div className="pf-section">{t('portfolio.gains.settings')}</div>
      <div className="pf-gains-opts">
        <span className="pf-gains-optlabel">{t('portfolio.gains.start')}</span>
        <select
          className="io-input pf-sel"
          aria-label={t('portfolio.gains.startMonth')}
          value={startMonth}
          onChange={(e) => {
            const m = Number(e.target.value);
            set({ gainsStartMonth: m, gainsStartDay: Math.min(startDay, maxDayOf(m)) });
          }}
        >
          {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
            <option key={m} value={m}>
              {monthName(m)}
            </option>
          ))}
        </select>
        <DayInput
          label={t('portfolio.gains.startDay')}
          value={startDay}
          max={maxDayOf(startMonth)}
          onCommit={(d) => set({ gainsStartDay: d })}
        />
        {startMonth !== DEFAULT_TAX_YEAR_START.month || startDay !== DEFAULT_TAX_YEAR_START.day ? (
          <button
            type="button"
            className="io-btn pf-btn"
            onClick={() => set({ gainsStartMonth: 1, gainsStartDay: 1 })}
          >
            {t('portfolio.gains.reset')}
          </button>
        ) : null}
      </div>
      <div className="pf-gains-opts">
        <span className="pf-gains-optlabel">{t('portfolio.gains.split')}</span>
        <div className="wl-seg pf-sort" role="group" aria-label={t('portfolio.gains.split')}>
          {TERM_SPLITS.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={termSplit === id}
              onClick={() => set({ termSplit: id })}
            >
              {t(id === '1y' ? 'portfolio.gains.split.1y' : 'portfolio.gains.split.none')}
            </button>
          ))}
        </div>
      </div>
      <p className="pf-muted pf-note">{t('portfolio.gains.hint')}</p>
      <p className="pf-muted pf-note">{t('portfolio.gains.disclaimer')}</p>
    </div>
  );
}
