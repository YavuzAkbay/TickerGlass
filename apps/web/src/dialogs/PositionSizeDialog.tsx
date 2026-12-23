import { useEffect, useState } from 'react';
import * as api from '../api/portfolio';
import { errorMessage } from '../api/client';
import { findDrawing, setDrawingStyle } from '../drawings/actions';
import { fmtMoney } from '../portfolio/fmt';
import { loadPortfolios, usePortfolio } from '../portfolio/store';
import { useLedger, useValuation } from '../portfolio/useValuation';
import { useLiveQuote } from '../quotes/hooks';
import { getChart } from '../store/chart';
import { useChartView } from '../store/chartView';
import { openPlanTrade, POSITION_TYPES } from '../sizing/commands';
import { sizePosition } from '../sizing/calc';
import { roundPrice } from '../sizing/plan';
import { useSizingPrefs, type AccountSource, type RiskUnit } from '../sizing/prefs';
import { Modal } from '../ui/Modal';
import { Reveal } from '../ui/Reveal';
import { toast } from '../ui/Toast';
import { Check, Row, Section, Segmented } from './controls';
import './dialogs.css';
import '../sidebar/sidebar.css';
import './positionSize.css';

/** Opened on a position drawing (`drawingId`) to prefill and write back, else from the chart. */
export interface PositionSizeArg {
  drawingId?: string;
}

/** Parse a typed number; NaN when empty or invalid. */
const parse = (s: string): number => (s.trim() === '' ? NaN : Number(s.replace(',', '.')));
const text = (v: number | undefined): string =>
  v === undefined || !Number.isFinite(v) ? '' : String(v);

function Field({
  id,
  value,
  onChange,
  placeholder,
  suffix,
  autoFocus,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  suffix?: string;
  autoFocus?: boolean;
}) {
  return (
    <span className="dlg-number">
      <input
        id={id}
        className="io-input"
        inputMode="decimal"
        autoFocus={autoFocus}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      {suffix ? <span className="dlg-number-suffix">{suffix}</span> : null}
    </span>
  );
}

const fixed = (v: number, digits = 2) =>
  v.toLocaleString(undefined, { maximumFractionDigits: digits });

export default function PositionSizeDialog({
  onClose,
  arg,
}: {
  onClose: () => void;
  arg?: unknown;
}) {
  const drawingId = (arg as PositionSizeArg | undefined)?.drawingId;
  const drawing = drawingId ? findDrawing(drawingId) : undefined;
  const onDrawing = !!drawing && POSITION_TYPES.includes(drawing.type);
  // Snapshot for initial state only; save() reads the store again.
  const prefs = useSizingPrefs.getState();
  const symbol = useChartView((s) => s.symbol);
  const quote = useLiveQuote(symbol);
  const live = quote?.last ?? undefined;

  const [source, setSource] = useState<AccountSource>(onDrawing ? 'manual' : prefs.accountSource);
  // On a drawing the session starts from its own account size, so nothing changes silently.
  const [manual, setManual] = useState(() =>
    text(onDrawing ? Number(drawing.style.accountSize) : prefs.accountSize),
  );
  const [portfolioId, setPortfolioId] = useState<string | null>(prefs.portfolioId);
  const [risk, setRisk] = useState(() => text(onDrawing ? Number(drawing.style.risk) : prefs.risk));
  const [unit, setUnit] = useState<RiskUnit>(
    onDrawing && drawing.style.riskUnit === 'currency'
      ? 'currency'
      : onDrawing
        ? 'percent'
        : prefs.riskUnit,
  );
  const [lot, setLot] = useState(() =>
    text(onDrawing ? Number(drawing.style.lotSize) : prefs.lotSize),
  );
  const [whole, setWhole] = useState(
    onDrawing ? drawing.style.wholeUnits !== false : prefs.wholeUnits,
  );
  const decimals = getChart()?.symbolDecimals;
  const level = (i: number) =>
    text(
      onDrawing && drawing.points[i] ? roundPrice(drawing.points[i].price, decimals) : undefined,
    );
  const [entry, setEntry] = useState(() => level(0));
  const [stop, setStop] = useState(() => level(2));
  const [target, setTarget] = useState(() => level(1));

  // Portfolio source: the chosen portfolio's value in its base currency.
  const portfolios = usePortfolio((s) => s.portfolios);
  const listStatus = usePortfolio((s) => s.listStatus);
  useEffect(() => {
    if (source === 'portfolio' && listStatus === 'idle') void loadPortfolios();
  }, [source, listStatus]);
  const portfolio =
    portfolios.find((p) => p.id === portfolioId) ??
    (source === 'portfolio' ? portfolios[0] : null) ??
    null;
  const [rows, setRows] = useState<{ id: string; list: api.Transaction[] } | null>(null);
  const [rowsError, setRowsError] = useState<{ id: string; message: string } | null>(null);
  const pid = source === 'portfolio' ? (portfolio?.id ?? null) : null;
  useEffect(() => {
    if (!pid) return;
    const ac = new AbortController();
    api
      .listTransactions(pid, undefined, { signal: ac.signal })
      .then((list) => setRows({ id: pid, list }))
      .catch((e) => {
        if (!ac.signal.aborted) setRowsError({ id: pid, message: errorMessage(e) });
      });
    return () => ac.abort();
  }, [pid]);
  const loaded = rows && rows.id === pid ? rows.list : null;
  const ledger = useLedger(portfolio, loaded ?? []);
  const valuation = useValuation(portfolio, ledger);
  const missing = valuation.missingPrices.length + valuation.missingFx.length;
  // Only a complete valuation counts: missing prices or FX rates would understate the total.
  const value = pid && loaded && missing === 0 ? valuation.totals.totalValue : null;
  const base = portfolio?.baseCurrency ?? 'USD';
  // Keep the last known value fresh for new drawings (the store skips tiny moves).
  useEffect(() => {
    if (pid && value !== null && value > 0) useSizingPrefs.getState().setPortfolioValue(pid, value);
  }, [pid, value]);
  const stored = useSizingPrefs((s) => s);
  const lastKnown =
    pid && pid === stored.portfolioId && stored.portfolioValue !== null
      ? { value: stored.portfolioValue, at: stored.portfolioValueAt }
      : null;
  const useLast = value === null || value <= 0;

  const account =
    source === 'manual' ? parse(manual) : !useLast ? (value ?? NaN) : (lastKnown?.value ?? NaN);

  const currencyMismatch =
    source === 'portfolio' &&
    !!quote?.currency &&
    quote.currency.toUpperCase() !== base.toUpperCase();

  const entryNum = entry.trim() === '' ? (live ?? NaN) : parse(entry);
  const out = sizePosition({
    entry: entryNum,
    stop: parse(stop),
    target: target.trim() === '' ? null : parse(target),
    account,
    risk: parse(risk),
    riskUnit: unit,
    lotSize: parse(lot),
    wholeUnits: whole,
  });
  const r = out.ok ? out.result : null;
  const money = (v: number) => (source === 'portfolio' ? fmtMoney(v, base) : fixed(v));

  const inputsValid =
    Number.isFinite(account) &&
    account > 0 &&
    Number.isFinite(parse(risk)) &&
    parse(risk) >= 0 &&
    parse(lot) > 0;

  const save = () => {
    if (!inputsValid) return;
    const prefs = useSizingPrefs.getState();
    prefs.save({
      accountSource: source,
      accountSize: source === 'manual' ? account : prefs.accountSize,
      portfolioId: source === 'portfolio' ? pid : prefs.portfolioId,
      portfolioValue:
        source === 'portfolio' && !useLast && value !== null ? value : prefs.portfolioValue,
      portfolioValueAt: source === 'portfolio' && !useLast ? Date.now() : prefs.portfolioValueAt,
      risk: parse(risk),
      riskUnit: unit,
      lotSize: parse(lot),
      wholeUnits: whole,
    });
    toast('Saved as the defaults for new position drawings', 'success');
  };

  const apply = () => {
    if (!drawingId || !inputsValid) return;
    setDrawingStyle(
      [drawingId],
      {
        accountSize: Math.round(account * 100) / 100,
        risk: parse(risk),
        riskUnit: unit,
        lotSize: parse(lot),
        wholeUnits: whole,
      },
      'Size position',
    );
    onClose();
  };

  return (
    <Modal
      title="Position size calculator"
      className="dlg-possize"
      onClose={onClose}
      width={460}
      footer={
        <>
          <button type="button" className="io-btn" disabled={!inputsValid} onClick={save}>
            Save as defaults
          </button>
          <div className="dlg-footer-spacer" />
          <button type="button" className="io-btn" onClick={onClose}>
            Close
          </button>
          {onDrawing ? (
            <button
              type="button"
              className="io-btn"
              onClick={() => {
                onClose();
                openPlanTrade(drawing.id);
              }}
            >
              Plan trade
            </button>
          ) : null}
          {onDrawing ? (
            <button
              type="button"
              className="io-btn io-btn-primary"
              disabled={!inputsValid}
              onClick={apply}
            >
              Apply to drawing
            </button>
          ) : null}
        </>
      }
    >
      <div className="dlg-settings-content">
        <Section title="Account">
          <Row label="Source">
            <Segmented<AccountSource>
              value={source}
              options={[
                ['manual', 'Manual'],
                ['portfolio', 'Portfolio'],
              ]}
              onChange={setSource}
            />
          </Row>
          {source === 'manual' ? (
            <div key="manual" className="io-enter">
              <Row label="Account size" htmlFor="ps-account">
                <Field id="ps-account" value={manual} onChange={setManual} autoFocus />
              </Row>
            </div>
          ) : (
            <div key="portfolio" className="io-enter">
              <Row label="Portfolio" htmlFor="ps-portfolio">
                <select
                  id="ps-portfolio"
                  className="io-input"
                  value={portfolio?.id ?? ''}
                  disabled={!portfolios.length}
                  onChange={(e) => setPortfolioId(e.target.value)}
                >
                  {portfolios.length ? null : <option value="">No portfolios</option>}
                  {portfolios.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Row>
              <Row label="Value">
                {pid && !useLast ? (
                  <b>{fmtMoney(value, base)}</b>
                ) : (
                  <span className="dlg-number-suffix">
                    {lastKnown ? (
                      <>
                        <b>{fmtMoney(lastKnown.value, base)}</b> last known
                        {lastKnown.at ? ` (${new Date(lastKnown.at).toLocaleDateString()})` : ''}
                      </>
                    ) : pid ? (
                      <span className="rs-skel ps-skel" role="status" aria-label="Loading" />
                    ) : (
                      'Choose a portfolio'
                    )}
                  </span>
                )}
              </Row>
              <Reveal open={rowsError !== null && rowsError.id === pid}>
                <p className="dlg-error" role="alert">
                  {rowsError?.message}
                </p>
              </Reveal>
              <Reveal open={!!pid && !!loaded && missing > 0}>
                <p className="dlg-error" role="alert">
                  {missing} {missing === 1 ? 'price' : 'prices'} missing: total not used.
                </p>
              </Reveal>
              {currencyMismatch ? (
                <p className="dlg-error" role="alert">
                  {symbol} is in {quote?.currency}, account in {base}: same currency assumed.
                </p>
              ) : (
                <p className="dlg-empty-hint">Assumes the symbol trades in {base}.</p>
              )}
            </div>
          )}
        </Section>
        <Section title="Risk and levels">
          <Row label="Risk" htmlFor="ps-risk">
            <div className="dlg-number ps-risk">
              <Field id="ps-risk" value={risk} onChange={setRisk} />
              <Segmented<RiskUnit>
                value={unit}
                options={[
                  ['percent', '%'],
                  ['currency', source === 'portfolio' ? base : 'Amount'],
                ]}
                onChange={setUnit}
              />
            </div>
          </Row>
          <Row label="Lot size" htmlFor="ps-lot">
            <div className="ps-lot">
              <Field id="ps-lot" value={lot} onChange={setLot} />
              <Check checked={whole} label="Whole units" onChange={setWhole} />
            </div>
          </Row>
          <div className="ps-levels">
            <label htmlFor="ps-entry">
              Entry
              <Field
                id="ps-entry"
                value={entry}
                onChange={setEntry}
                placeholder={live !== undefined ? String(live) : 'Entry'}
              />
            </label>
            <label htmlFor="ps-stop">
              Stop
              <Field id="ps-stop" value={stop} onChange={setStop} placeholder="Stop" />
            </label>
            <label htmlFor="ps-target">
              Target (optional)
              <Field id="ps-target" value={target} onChange={setTarget} placeholder="Target" />
            </label>
          </div>
        </Section>
        <Section title="Result">
          {r ? (
            <div key="result" className="io-enter">
              <div className="ps-result" aria-live="polite">
                <div>
                  <span>{parse(lot) > 1 ? 'Size (lots)' : 'Size'}</span>
                  <b>
                    {fixed(r.qty, 4)}
                    <em className="ps-tag">{r.side === 'long' ? 'Long' : 'Short'}</em>
                  </b>
                </div>
                <div>
                  <span>Position value</span>
                  <b>
                    {money(r.positionValue)} ({fixed(r.accountPercent, 1)}%)
                  </b>
                </div>
                <div>
                  <span>Risk at stop</span>
                  <b>{money(r.lossAmount)}</b>
                </div>
                <div>
                  <span>Reward / risk</span>
                  <b>
                    {r.riskReward !== null && r.profitAmount !== null
                      ? `${r.riskReward.toFixed(2)} (${money(r.profitAmount)})`
                      : '—'}
                  </b>
                </div>
              </div>
              <Reveal open={r.targetIgnored}>
                <p className="dlg-empty-hint">Target is on the loss side: ignored.</p>
              </Reveal>
              <Reveal open={r.needsMargin}>
                <p className="dlg-error" role="alert">
                  Costs more than the account: needs margin.
                </p>
              </Reveal>
              <Reveal open={r.qty === 0}>
                <p className="dlg-error" role="alert">
                  Risk budget is too small for one unit.
                </p>
              </Reveal>
            </div>
          ) : (
            <p key="reason" className="dlg-empty-hint io-enter">
              {out.ok ? '' : out.reason}
            </p>
          )}
        </Section>
      </div>
    </Modal>
  );
}
