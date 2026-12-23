import {
  ChevronRight,
  Copy,
  MoreHorizontal,
  Pencil,
  ReceiptText,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { errorMessage } from '../api/client';
import type { Portfolio, Transaction } from '../api/portfolio';
import { formatLocale } from '../sidebar/format';
import { openContextMenu } from '../ui/ContextMenu';
import { PanelEmpty } from '../ui/PanelEmpty';
import { confirmDialog } from '../ui/Prompt';
import { toast } from '../ui/Toast';
import { useLongPress } from '../ui/useLongPress';
import { fmtDateTime, fmtMoney, fmtMoneySigned, fmtQty, moneyDigits, tone } from './fmt';
import {
  filterActivity,
  groupByMonth,
  importBatches,
  KIND_GROUPS,
  newestFirst,
  type MonthGroup,
} from './model';
import {
  openComposer,
  openEditor,
  removeTransaction,
  undoImportBatch,
  usePortfolio,
} from './store';
import { formFromTransaction, KIND_LABEL, toLocalInput } from './txForm';

const PAGE = 200;

/** One-line description of a row's economics. */
function describe(t: Transaction): string {
  switch (t.kind) {
    case 'buy':
    case 'sell':
      return `${fmtQty(t.quantity)} @ ${fmtMoney(t.price, t.currency)}`;
    case 'split':
      return `${fmtQty(t.quantity)}-for-1`;
    default:
      return fmtMoney(t.amount, t.currency);
  }
}

function monthLabel(key: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  if (!m) return key;
  return new Date(Number(m[1]), Number(m[2]) - 1, 1).toLocaleDateString(formatLocale(), {
    month: 'long',
    year: 'numeric',
  });
}

function duplicate(t: Transaction): void {
  const { kind: _kind, ...rest } = formFromTransaction(t);
  openComposer(t.kind, { ...rest, time: toLocalInput(new Date()) });
}

async function remove(t: Transaction): Promise<void> {
  const ok = await confirmDialog({
    title: 'Delete transaction',
    message: `Delete this ${KIND_LABEL[t.kind].toLowerCase()}${t.symbol ? ` of ${t.symbol}` : ''}? Journal entries linked to it are kept, unlinked.`,
    okLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  try {
    await removeTransaction(t.id);
  } catch (e) {
    toast(`Delete failed: ${errorMessage(e)}`, 'error');
  }
}

function rowMenu(t: Transaction, x: number, y: number): void {
  openContextMenu(x, y, [
    { label: 'Edit', icon: Pencil, onSelect: () => openEditor(t) },
    { label: 'Duplicate', icon: Copy, onSelect: () => duplicate(t) },
    { type: 'separator' },
    { label: 'Delete', icon: Trash2, danger: true, onSelect: () => void remove(t) },
  ]);
}

function TxRow({ t }: { t: Transaction }) {
  const long = useLongPress((x, y) => rowMenu(t, x, y));
  return (
    <li
      className="pf-tx"
      onContextMenu={(e) => {
        e.preventDefault();
        rowMenu(t, e.clientX, e.clientY);
      }}
      {...long}
    >
      <button type="button" className="pf-row" title="Edit" onClick={() => openEditor(t)}>
        <span className="pf-row-sym">
          <span className={`pf-kind ${t.kind}`}>{KIND_LABEL[t.kind]}</span> {t.symbol ?? ''}
        </span>
        <span className="pf-row-r pf-money">{describe(t)}</span>
        <span className={`pf-row-sub${t.source === 'manual' ? ' pf-row-wide' : ''}`}>
          {fmtDateTime(t.time)}
          {t.fee > 0 ? ` · fee ${fmtMoney(t.fee, t.currency)}` : ''}
        </span>
        {t.source !== 'manual' ? (
          <span className="pf-row-sub pf-row-r">{t.source.replace('import:', '')}</span>
        ) : null}
      </button>
      {/* Touch only: the same menu as right-click, without the long press. */}
      <button
        type="button"
        className="pf-tx-more"
        aria-label={`More actions for ${KIND_LABEL[t.kind].toLowerCase()}${t.symbol ? ` ${t.symbol}` : ''}, ${fmtDateTime(t.time)}`}
        aria-haspopup="menu"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          rowMenu(t, r.right, r.bottom);
        }}
      >
        <MoreHorizontal size={16} />
      </button>
    </li>
  );
}

function MonthHeader({ g }: { g: MonthGroup }) {
  const nets = Object.entries(g.net).filter(([, v]) => Math.abs(v) > 1e-9);
  return (
    <div className="pf-month">
      <span>{monthLabel(g.key)}</span>
      <span className="pf-month-net" title="Net cash flow of the month">
        {nets.map(([ccy, v]) => (
          <span key={ccy} className={`pf-money ${tone(v, moneyDigits(ccy))}`}>
            {fmtMoneySigned(v, ccy)}
          </span>
        ))}
      </span>
    </div>
  );
}

interface Props {
  portfolio: Portfolio;
  transactions: readonly Transaction[];
}

export function Activity({ portfolio, transactions }: Props) {
  const symbol = usePortfolio((s) => s.activitySymbol);
  const [groups, setGroups] = useState<string[]>([]);
  const [shown, setShown] = useState(PAGE);
  const [importsOpen, setImportsOpen] = useState(false);

  const kinds = useMemo(
    () => KIND_GROUPS.filter((g) => groups.includes(g.id)).flatMap((g) => [...g.kinds]),
    [groups],
  );
  const rows = useMemo(
    () => filterActivity(newestFirst(transactions), { symbol, kinds }),
    [transactions, symbol, kinds],
  );
  const months = useMemo(() => groupByMonth(rows.slice(0, shown)), [rows, shown]);
  const batches = useMemo(() => importBatches(transactions), [transactions]);

  const setSymbol = (v: string) => {
    usePortfolio.getState().set({ activitySymbol: v });
    setShown(PAGE);
  };
  const toggle = (id: string) => {
    setGroups((g) => (g.includes(id) ? g.filter((x) => x !== id) : [...g, id]));
    setShown(PAGE);
  };

  const undo = async (batch: string, count: number) => {
    const ok = await confirmDialog({
      title: 'Undo import',
      message: `Remove the ${count} transaction${count === 1 ? '' : 's'} added by this import?`,
      okLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      const n = await undoImportBatch(portfolio.id, batch);
      toast(`Removed ${n} transaction${n === 1 ? '' : 's'}`, 'success');
    } catch (e) {
      toast(`Undo failed: ${errorMessage(e)}`, 'error');
    }
  };

  return (
    <div>
      <div className="pf-toolbar">
        <label className="pf-filter pf-filter-inline">
          <Search size={13} aria-hidden="true" />
          <input
            autoCapitalize="characters"
            spellCheck={false}
            aria-label="Filter by symbol"
            placeholder="Symbol"
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
          />
          {symbol ? (
            <button
              type="button"
              className="pf-filter-clear"
              aria-label="Clear symbol filter"
              onClick={() => setSymbol('')}
            >
              <X size={12} />
            </button>
          ) : null}
        </label>
        <button
          type="button"
          className="io-btn pf-btn"
          onClick={() => usePortfolio.getState().set({ importing: true })}
        >
          <Upload size={14} /> Import CSV
        </button>
      </div>
      <div className="pf-filters" role="group" aria-label="Filter by type">
        {KIND_GROUPS.map((g) => (
          <button
            key={g.id}
            type="button"
            className="pf-pill pf-pill-filter"
            aria-pressed={groups.includes(g.id)}
            onClick={() => toggle(g.id)}
          >
            {g.label}
          </button>
        ))}
      </div>

      {batches.length ? (
        <>
          <button
            type="button"
            className="pf-section pf-disclosure"
            aria-expanded={importsOpen}
            onClick={() => setImportsOpen((o) => !o)}
          >
            <ChevronRight size={13} aria-hidden="true" />
            Imports <span className="pf-count">{batches.length}</span>
          </button>
          {importsOpen ? (
            <div className="pf-batches">
              {batches.slice(0, 10).map((b) => (
                <div key={b.batch} className="pf-batch">
                  <span className="pf-muted">
                    {b.source.replace('import:', '')} · {b.count} rows · {fmtDateTime(b.createdAt)}
                  </span>
                  <button
                    type="button"
                    className="io-btn pf-btn"
                    onClick={() => void undo(b.batch, b.count)}
                  >
                    Undo
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </>
      ) : null}

      <div className="pf-section">
        Transactions <span className="pf-count">{rows.length}</span>
      </div>
      {rows.length === 0 ? (
        transactions.length === 0 ? (
          <PanelEmpty
            icon={ReceiptText}
            title="No transactions yet"
            text="Type a trade above, use Add, or import a broker CSV."
          />
        ) : (
          <PanelEmpty
            icon={Search}
            title="No matching transactions"
            text="No transactions match the filter."
          />
        )
      ) : (
        months.map((g) => (
          <section key={g.key} aria-label={monthLabel(g.key)}>
            <MonthHeader g={g} />
            <ul className="pf-rows">
              {g.rows.map((t) => (
                <TxRow key={t.id} t={t} />
              ))}
            </ul>
          </section>
        ))
      )}
      {rows.length > shown ? (
        <div className="pf-pad">
          <button type="button" className="io-btn pf-btn" onClick={() => setShown(shown + PAGE)}>
            Show more ({rows.length - shown} left)
          </button>
        </div>
      ) : null}
    </div>
  );
}
