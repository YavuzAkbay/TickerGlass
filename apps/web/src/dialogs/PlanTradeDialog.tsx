import { Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { errorMessage } from '../api/client';
import { encodeUnder } from '../ai/image';
import { createNote } from '../api/persistence';
import { findDrawing } from '../drawings/actions';
import { addTags } from '../portfolio/journalDraft';
import {
  addJournalEntry,
  attachScreenshot,
  loadPortfolios,
  usePortfolio,
} from '../portfolio/store';
import { buildPlan, planFromPosition } from '../sizing/plan';
import { getChart } from '../store/chart';
import { useChartView } from '../store/chartView';
import { Modal } from '../ui/Modal';
import { Reveal } from '../ui/Reveal';
import { toast } from '../ui/Toast';
import { Check, Row, Section } from './controls';
import './dialogs.css';
import './planTrade.css';

/** Opened on a long/short position drawing. */
export interface PlanTradeArg {
  drawingId?: string;
}

/** Parse a typed number; NaN when empty or invalid. */
const parse = (s: string): number => (s.trim() === '' ? NaN : Number(s.replace(',', '.')));
const text = (v: number | null | undefined): string =>
  v === null || v === undefined || !Number.isFinite(v) ? '' : String(v);

/** The server's screenshot limit is 5 MiB. */
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024 - 1;

/** The drawing's pane picture, cropped around it; null when no chart is open. */
async function drawingShot(from: number, to: number): Promise<Blob | null> {
  const chart = getChart();
  if (!chart) return null;
  return encodeUnder(chart.takeScreenshot({ from, to, minAspect: 0.9 }), MAX_SCREENSHOT_BYTES);
}

export default function PlanTradeDialog({ onClose, arg }: { onClose: () => void; arg?: unknown }) {
  const drawingId = (arg as PlanTradeArg | undefined)?.drawingId;
  const defaults = useMemo(() => {
    const d = drawingId ? findDrawing(drawingId) : undefined;
    return d ? planFromPosition(d, getChart()?.symbolDecimals) : null;
  }, [drawingId]);
  const chartSymbol = useChartView((s) => s.symbol);

  const portfolios = usePortfolio((s) => s.portfolios);
  const listStatus = usePortfolio((s) => s.listStatus);
  const activeId = usePortfolio((s) => s.activeId);
  useEffect(() => {
    if (listStatus === 'idle') void loadPortfolios();
  }, [listStatus]);
  const [chosen, setChosen] = useState<string | null>(null);
  const portfolioId =
    portfolios.find((p) => p.id === (chosen ?? activeId))?.id ?? portfolios[0]?.id ?? '';

  const [symbol, setSymbol] = useState(chartSymbol);
  const [entry, setEntry] = useState(text(defaults?.entry));
  const [stop, setStop] = useState(text(defaults?.stop));
  const [target, setTarget] = useState(text(defaults?.target));
  const [quantity, setQuantity] = useState(text(defaults?.quantity));
  const [setup, setSetup] = useState('');
  const [tags, setTags] = useState('');
  const [note, setNote] = useState('');
  const [shot, setShot] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (busy || !defaults) return;
    if (!portfolioId) {
      setError('Create a portfolio first');
      return;
    }
    const plan = (noteId: string | null) =>
      buildPlan({
        side: defaults.side,
        entry: parse(entry),
        stop: parse(stop),
        target: target.trim() === '' ? null : parse(target),
        quantity: quantity.trim() === '' ? null : parse(quantity),
        symbol,
        setup,
        tags: addTags([], tags),
        noteId,
      });
    const check = plan(null);
    if (!check.ok) {
      setError(check.reason);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let noteId: string | null = null;
      if (note.trim()) {
        const n = await createNote({ text: note, symbol: check.value.symbol, kind: 'journal' });
        noteId = n.id;
      }
      const res = plan(noteId);
      if (!res.ok) throw new Error(res.reason);
      const created = await addJournalEntry(portfolioId, res.value);
      if (shot) {
        try {
          const blob = await drawingShot(defaults.from, defaults.to);
          if (!blob) throw new Error('could not make the image');
          await attachScreenshot(created.id, blob);
        } catch (e) {
          toast(`Plan saved, but the chart screenshot failed: ${errorMessage(e)}`, 'error');
          onClose();
          return;
        }
      }
      toast('Plan added to the journal', 'success');
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Plan trade"
      className="dlg-plan"
      onClose={onClose}
      width={460}
      footer={
        <>
          <div className="dlg-footer-spacer" />
          <button type="button" className="io-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="io-btn io-btn-primary"
            disabled={busy || !defaults}
            onClick={() => void submit()}
          >
            {busy ? <Loader2 size={14} className="io-spin" aria-hidden="true" /> : null}
            Add to journal
          </button>
        </>
      }
    >
      <div className="dlg-settings-content">
        {defaults ? (
          <Section title="Plan">
            <Row label="Portfolio" htmlFor="pt-portfolio">
              <select
                id="pt-portfolio"
                className="io-input"
                value={portfolioId}
                disabled={!portfolios.length}
                onChange={(e) => setChosen(e.target.value)}
              >
                {portfolios.length ? null : <option value="">No portfolios</option>}
                {portfolios.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Row>
            <Row label="Symbol" htmlFor="pt-symbol">
              <span className="dlg-number">
                <input
                  id="pt-symbol"
                  className="io-input symbol-input"
                  maxLength={32}
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value)}
                />
                <em className="pt-tag">{defaults.side === 'long' ? 'Long' : 'Short'}</em>
              </span>
            </Row>
            <div className="pt-levels">
              {(
                [
                  ['pt-entry', 'Entry', entry, setEntry],
                  ['pt-stop', 'Stop', stop, setStop],
                  ['pt-target', 'Target', target, setTarget],
                  ['pt-qty', 'Quantity', quantity, setQuantity],
                ] as const
              ).map(([id, label, value, set]) => (
                <label key={id} htmlFor={id}>
                  {label}
                  <input
                    id={id}
                    className="io-input"
                    inputMode="decimal"
                    value={value}
                    onChange={(e) => set(e.target.value)}
                  />
                </label>
              ))}
            </div>
          </Section>
        ) : (
          <p className="dlg-error" role="alert">
            Select a long or short position drawing to plan a trade.
          </p>
        )}
        {defaults ? (
          <Section title="Journal">
            <Row label="Setup" htmlFor="pt-setup">
              <input
                id="pt-setup"
                className="io-input"
                maxLength={80}
                placeholder="Breakout, pullback…"
                value={setup}
                onChange={(e) => setSetup(e.target.value)}
              />
            </Row>
            <Row label="Tags" htmlFor="pt-tags">
              <input
                id="pt-tags"
                className="io-input"
                placeholder="Comma separated"
                value={tags}
                onChange={(e) => setTags(e.target.value)}
              />
            </Row>
            <textarea
              className="io-input pt-note"
              rows={3}
              aria-label="Note"
              placeholder="Why this trade, what you saw"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <Check checked={shot} label="Attach chart screenshot" onChange={setShot} />
          </Section>
        ) : null}
        <Reveal open={!!error}>
          <p className="dlg-error" role="alert">
            {error}
          </p>
        </Reveal>
      </div>
    </Modal>
  );
}
