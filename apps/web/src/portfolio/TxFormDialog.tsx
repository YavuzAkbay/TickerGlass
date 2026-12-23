import type { Ledger, TxKind } from '@tickerglass/portfolio';
import { ChevronDown, Plus } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { errorMessage } from '../api/client';
import { transactionConflict, type Portfolio, type Transaction } from '../api/portfolio';
import { useLiveQuote } from '../quotes/hooks';
import { Menu, type MenuItem } from '../ui/Menu';
import { Modal } from '../ui/Modal';
import { Popover } from '../ui/Popover';
import { confirmDialog } from '../ui/Prompt';
import { toast } from '../ui/Toast';
import { fmtMoney, fmtQty } from './fmt';
import { CurrencySelect } from './CurrencySelect';
import { outsideRange } from './dayRange';
import { tradePrefill } from './logTrade';
import { addTransaction, reloadTransactions, removeTransaction, saveTransaction } from './store';
import { TickerInput } from './TickerInput';
import {
  formTotal,
  KIND_LABEL,
  KIND_RULES,
  nextForm,
  parseTyped,
  toLocalInput,
  validateTxForm,
  withKind,
  type TxFormErrors,
  type TxFormField,
  type TxFormState,
} from './txForm';
import { useDayRange } from './useDayRange';
import { useSymbolCheck } from './useSymbolCheck';

/** `YYYY-MM-DD` as "14 Mar", with the year when it is not this year. */
function fmtDay(date: string): string {
  const d = new Date(`${date}T12:00:00`);
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(thisYear ? {} : { year: 'numeric' }),
  });
}

/** Kinds with their own pill; the rest sit under "More". */
const MAIN_KINDS: readonly TxKind[] = ['buy', 'sell', 'dividend', 'cashIn'];
const MORE_KINDS: readonly TxKind[] = ['cashOut', 'interest', 'fee', 'split'];
const PILL_LABEL: Partial<Record<TxKind, string>> = { cashIn: 'Deposit' };

interface Props {
  portfolio: Portfolio;
  /** Row being edited; null adds a new one. */
  editing: Transaction | null;
  initial: TxFormState;
  /** Open positions, for the "Max" chip and the currency of a held symbol. */
  ledger?: Ledger;
  /** Called with the first row this dialog adds. */
  onCreated?: (tx: Transaction) => void;
  onClose: () => void;
}

export function TxFormDialog({ portfolio, editing, initial, ledger, onCreated, onClose }: Props) {
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<TxFormErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(0);
  // The currency follows the symbol until the user sets it.
  const [ccyTouched, setCcyTouched] = useState(
    !!editing || initial.currency !== portfolio.baseCurrency,
  );
  const [moreAnchor, setMoreAnchor] = useState<HTMLButtonElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const qtyRef = useRef<HTMLInputElement>(null);
  const created = useRef(false);
  const uid = useId();
  const [noteOpen, setNoteOpen] = useState(false);
  const rules = KIND_RULES[form.kind];

  const symbol = form.symbol.trim().toUpperCase();
  const [quoteSymbol, setQuoteSymbol] = useState(symbol);
  useEffect(() => {
    const id = setTimeout(() => setQuoteSymbol(symbol), 300);
    return () => clearTimeout(id);
  }, [symbol]);
  const live = useLiveQuote(rules.symbol !== 'none' && quoteSymbol ? quoteSymbol : null);
  const prefill = useMemo(
    () =>
      live && quoteSymbol
        ? tradePrefill(quoteSymbol, live.currency, live.last, portfolio.baseCurrency)
        : null,
    [live, quoteSymbol, portfolio.baseCurrency],
  );
  const held = useMemo(
    () => ledger?.positions.find((p) => p.symbol === symbol && p.quantity > 0) ?? null,
    [ledger, symbol],
  );

  // Currency follows the held position, else the quote, until the user changes it.
  const symCheck = useSymbolCheck(rules.symbol !== 'none' ? symbol : null);
  const metaCcy =
    symCheck.state === 'ok' && symCheck.meta.currency
      ? tradePrefill(symbol, symCheck.meta.currency, null, portfolio.baseCurrency).currency
      : null;
  const autoCcy = held?.currency ?? (live?.currency ? prefill?.currency : null) ?? metaCcy ?? null;

  // The chosen day's bar: a past day offers its close instead of the last price, and a price
  // outside the day's range gets a soft warning (transfers and ESPP fills are legit, so no block).
  const tradeDate = /^\d{4}-\d{2}-\d{2}/.test(form.time) ? form.time.slice(0, 10) : null;
  const isToday = tradeDate === toLocalInput(new Date()).slice(0, 10);
  const quoteCcy = live?.currency ?? (symCheck.state === 'ok' ? symCheck.meta.currency : null);
  const dayRaw = useDayRange(
    rules.price !== 'none' && quoteSymbol && quoteSymbol === symbol && quoteCcy
      ? quoteSymbol
      : null,
    tradeDate,
  );
  const day = useMemo(() => {
    if (!dayRaw) return null;
    const conv = (v: number) => tradePrefill(symbol, quoteCcy, v, portfolio.baseCurrency);
    const close = conv(dayRaw.close);
    const low = conv(dayRaw.low).price;
    const high = conv(dayRaw.high).price;
    if (close.price == null || low == null || high == null) return null;
    return { currency: close.currency, close: close.price, low, high };
  }, [dayRaw, symbol, quoteCcy, portfolio.baseCurrency]);
  const priceNum = parseTyped(form.price);
  const priceWarn =
    day &&
    day.currency === form.currency.trim().toUpperCase() &&
    priceNum !== null &&
    Number.isFinite(priceNum) &&
    priceNum > 0 &&
    outsideRange(priceNum, day)
      ? `Outside ${symbol}'s range on ${fmtDay(tradeDate!)}: ${fmtMoney(day.low, day.currency)} – ${fmtMoney(day.high, day.currency)}`
      : null;

  useEffect(() => {
    if (!ccyTouched && autoCcy && autoCcy !== form.currency)
      setForm((f) => ({ ...f, currency: autoCcy }));
  }, [autoCcy, ccyTouched, form.currency]);

  const set = (field: TxFormField, value: string) => {
    setForm((f) => ({ ...f, [field]: value }));
    setErrors((e) => (e[field] ? { ...e, [field]: undefined } : e));
  };

  const pickKind = (kind: TxKind) => {
    setForm((f) => withKind(f, kind));
    setErrors({});
  };

  const submit = async (again = false) => {
    if (busy) return;
    const res = validateTxForm(form, editing);
    if (!res.ok) {
      setErrors(res.errors);
      return;
    }
    // An unknown ticker would never get a price; a symbol kept from an edit is left alone.
    if (symCheck.state === 'unknown' && !(editing && editing.symbol === res.tx.symbol)) return;
    setBusy(true);
    setError(null);
    try {
      if (editing) await saveTransaction(editing, res.tx);
      else {
        const row = await addTransaction(portfolio.id, res.tx);
        if (!created.current) {
          created.current = true;
          onCreated?.(row);
        }
      }
      if (again && !editing) {
        setForm(nextForm(form));
        setNoteOpen(false);
        setErrors({});
        setAdded((n) => n + 1);
        setBusy(false);
        requestAnimationFrame(() => qtyRef.current?.focus());
        return;
      }
      onClose();
    } catch (e) {
      if (editing && transactionConflict(e)) {
        toast('This transaction was changed elsewhere; reloaded.', 'error');
        void reloadTransactions(portfolio.id);
        onClose();
        return;
      }
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!editing || busy) return;
    const ok = await confirmDialog({
      title: 'Delete transaction',
      message: 'Delete this transaction? Journal entries linked to it are kept, unlinked.',
      okLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await removeTransaction(editing.id);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  /** A small fill-in button beside a field label; `value` is set in the number font. */
  const chip = (label: string, onClick: () => void, title?: string, value?: string) => (
    <button type="button" className="pf-pill" title={title} onClick={onClick}>
      {label}
      {value ? <span className="pf-pill-num">{value}</span> : null}
    </button>
  );

  const input = (
    field: TxFormField,
    label: string,
    props: Record<string, unknown> = {},
    extra?: ReactNode,
    wide = false,
    warn?: string | null,
  ) => (
    <div className={`pf-field${wide ? ' wide' : ''}`}>
      <div className="pf-field-head">
        <label htmlFor={`${uid}-${field}`}>{label}</label>
        {extra}
      </div>
      <input
        id={`${uid}-${field}`}
        className="io-input"
        value={form[field]}
        aria-invalid={!!errors[field]}
        onChange={(e) => set(field, e.target.value)}
        {...props}
      />
      {errors[field] ? (
        <span className="pf-field-err">{errors[field]}</span>
      ) : warn ? (
        <span className="pf-field-warn" role="status">
          {warn}
        </span>
      ) : null}
    </div>
  );

  const total = formTotal(form);
  const moreKind = MORE_KINDS.includes(form.kind) ? form.kind : null;
  const moreItems: MenuItem[] = MORE_KINDS.map((k) => ({
    label: KIND_LABEL[k],
    checked: form.kind === k,
    onSelect: () => pickKind(k),
  }));
  const yesterday = () => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return toLocalInput(d);
  };

  return (
    <Modal
      title={editing ? 'Edit transaction' : 'Add transaction'}
      className="pf-dlg"
      onClose={onClose}
      width={460}
      footer={
        <>
          {editing ? (
            <button
              type="button"
              className="io-btn io-btn-danger-quiet"
              disabled={busy}
              onClick={() => void remove()}
            >
              Delete
            </button>
          ) : added ? (
            <span className="pf-muted">{added} added</span>
          ) : null}
          <div className="io-spacer" />
          <button type="button" className="io-btn" onClick={onClose}>
            {added ? 'Done' : 'Cancel'}
          </button>
          {!editing ? (
            <button
              type="button"
              className="io-btn"
              disabled={busy}
              title="Add and keep the form open (Shift+Enter)"
              onClick={() => void submit(true)}
            >
              Add &amp; new
            </button>
          ) : null}
          <button
            type="button"
            className="io-btn io-btn-primary"
            disabled={busy}
            onClick={() => void submit()}
          >
            {editing ? 'Save' : 'Add'}
          </button>
        </>
      }
    >
      <form
        className="pf-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        onKeyDown={(e) => {
          if (
            e.key === 'Enter' &&
            e.shiftKey &&
            !editing &&
            (e.target as HTMLElement).tagName !== 'TEXTAREA'
          ) {
            e.preventDefault();
            void submit(true);
          }
        }}
      >
        <div className="wl-seg pf-kinds wide" role="radiogroup" aria-label="Type">
          {MAIN_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={form.kind === k}
              aria-pressed={form.kind === k}
              onClick={() => pickKind(k)}
            >
              {PILL_LABEL[k] ?? KIND_LABEL[k]}
            </button>
          ))}
          <button
            ref={setMoreAnchor}
            type="button"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            aria-pressed={!!moreKind}
            onClick={() => setMoreOpen((o) => !o)}
          >
            {moreKind ? KIND_LABEL[moreKind] : 'More'} <ChevronDown size={12} aria-hidden="true" />
          </button>
        </div>
        <Popover
          anchor={moreAnchor}
          open={moreOpen}
          onClose={() => setMoreOpen(false)}
          ignore={[moreAnchor]}
          placement="bottom-end"
        >
          <Menu items={moreItems} onClose={() => setMoreOpen(false)} />
        </Popover>

        {rules.symbol !== 'none' ? (
          <div className="pf-field wide">
            <div className="pf-field-head">
              <label htmlFor={`${uid}-symbol`}>
                {rules.symbol === 'opt' ? 'Symbol (optional)' : 'Symbol'}
              </label>
            </div>
            <TickerInput
              id={`${uid}-symbol`}
              value={form.symbol}
              check={symCheck}
              placeholder="Search a ticker, e.g. AAPL"
              error={errors.symbol}
              autoFocus={!editing && !initial.symbol}
              onChange={(v) => set('symbol', v)}
              onPick={() => requestAnimationFrame(() => qtyRef.current?.focus())}
            />
          </div>
        ) : null}
        {rules.quantity !== 'none'
          ? input(
              'quantity',
              rules.quantityLabel,
              {
                inputMode: 'decimal',
                ref: qtyRef,
                autoFocus: !editing && !!initial.symbol && !initial.quantity,
              },
              form.kind === 'sell' && held
                ? chip(
                    'Max',
                    () => set('quantity', String(held.quantity)),
                    'Sell the whole position',
                    fmtQty(held.quantity),
                  )
                : null,
            )
          : null}
        {rules.price !== 'none'
          ? input(
              'price',
              'Price per share',
              { inputMode: 'decimal' },
              !isToday && day && day.currency === form.currency.trim().toUpperCase()
                ? chip(
                    `Close ${fmtDay(tradeDate!)}`,
                    () => set('price', String(day.close)),
                    "Use that day's closing price",
                    fmtMoney(day.close, day.currency),
                  )
                : isToday &&
                    prefill?.price != null &&
                    prefill.currency === form.currency.trim().toUpperCase()
                  ? chip(
                      'Last',
                      () => set('price', String(prefill.price)),
                      'Use the last price',
                      fmtMoney(prefill.price, prefill.currency),
                    )
                  : null,
              false,
              priceWarn,
            )
          : null}
        {rules.amount !== 'none'
          ? input('amount', rules.amountLabel, {
              inputMode: 'decimal',
              ref: rules.quantity === 'none' ? qtyRef : undefined,
              autoFocus: !editing && rules.symbol === 'none',
            })
          : null}
        {rules.fee ? input('fee', `${rules.feeLabel} (optional)`, { inputMode: 'decimal' }) : null}
        <div className="pf-field">
          <div className="pf-field-head">
            <label htmlFor={`${uid}-currency`}>Currency</label>
          </div>
          <CurrencySelect
            id={`${uid}-currency`}
            value={form.currency}
            invalid={!!errors.currency}
            onChange={(c) => {
              setCcyTouched(true);
              set('currency', c);
            }}
          />
          {errors.currency ? <span className="pf-field-err">{errors.currency}</span> : null}
        </div>
        {input(
          'time',
          'Date and time',
          { type: 'datetime-local' },
          <>
            {chip('Now', () => set('time', toLocalInput(new Date())))}
            {chip('Yesterday', () => set('time', yesterday()))}
          </>,
          true,
        )}
        {total !== null ? (
          <div className="pf-total-line wide">
            <span>{total.label}</span>
            <span className="pf-total-line-v">
              {fmtMoney(total.value, form.currency.trim().toUpperCase() || portfolio.baseCurrency)}
            </span>
          </div>
        ) : null}
        {noteOpen || form.note ? (
          <div className="pf-field wide">
            <div className="pf-field-head">
              <label htmlFor={`${uid}-note`}>Note</label>
            </div>
            <textarea
              id={`${uid}-note`}
              className="io-input"
              maxLength={2000}
              rows={2}
              autoFocus={noteOpen && !initial.note}
              value={form.note}
              onChange={(e) => set('note', e.target.value)}
            />
          </div>
        ) : (
          <button type="button" className="pf-add-note" onClick={() => setNoteOpen(true)}>
            <Plus size={13} aria-hidden="true" /> Add a note
          </button>
        )}
        {error ? (
          <p className="pf-dlg-err" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
