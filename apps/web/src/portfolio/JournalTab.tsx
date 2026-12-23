import { Image, Loader2, NotebookPen, Plus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { errorMessage } from '../api/client';
import { useT } from '../i18n';
import type { JournalEntry, Portfolio, Transaction } from '../api/portfolio';
import type { Ledger } from '@tickerglass/portfolio';
import { useChartView } from '../store/chartView';
import { PanelEmpty } from '../ui/PanelEmpty';
import { toast } from '../ui/Toast';
import { fmtDate, fmtR, tone } from './fmt';
import { JournalEditor } from './JournalEditor';
import { JournalStats } from './JournalStats';
import {
  entryR,
  filterByStatus,
  filterEntries,
  filterOptions,
  lotsByOpenTx,
  planRR,
  type StatusFilter,
} from './journalDraft';
import { addJournalEntry, usePortfolio } from './store';

interface Props {
  portfolio: Portfolio;
  transactions: readonly Transaction[];
  ledger: Ledger;
}

/** `Long · entry 100 · stop 95 · target 110 · qty 20 · R:R 2.00` */
function planLine(e: JournalEntry): string {
  const rr = planRR(e.side, e.entry, e.stop, e.target);
  return [
    e.side === 'long' ? 'Long' : e.side === 'short' ? 'Short' : null,
    e.entry !== null ? `entry ${e.entry}` : null,
    e.stop !== null ? `stop ${e.stop}` : null,
    e.target !== null ? `target ${e.target}` : null,
    e.quantity !== null ? `qty ${e.quantity}` : null,
    rr !== null ? `R:R ${rr.toFixed(2)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function JournalTab({ portfolio, transactions, ledger }: Props) {
  const t = useT();
  const [view, setView] = useState<'list' | 'stats'>('list');
  const [statsSeen, setStatsSeen] = useState(false);
  const journal = usePortfolio((s) => s.journal);
  const chartSymbol = useChartView((s) => s.symbol);
  const selected = usePortfolio((s) => s.journalOpen);
  const setSelected = (id: string | null) => usePortfolio.getState().set({ journalOpen: id });
  const [filter, setFilter] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [busy, setBusy] = useState(false);

  const options = useMemo(() => filterOptions(journal), [journal]);
  const hasPlans = useMemo(() => journal.some((j) => j.status !== null), [journal]);
  const shown = useMemo(
    () => filterEntries(filterByStatus(journal, status), filter),
    [journal, status, filter],
  );
  const lots = useMemo(() => lotsByOpenTx(ledger.closedLots), [ledger.closedLots]);
  const entry = selected ? journal.find((j) => j.id === selected) : undefined;

  const create = async () => {
    setBusy(true);
    try {
      const e = await addJournalEntry(portfolio.id, {
        transactionId: null,
        symbol: chartSymbol || null,
        noteId: null,
        setup: null,
        tags: [],
        stop: null,
        rMultiple: null,
      });
      setSelected(e.id);
    } catch (err) {
      toast(`Could not add the entry: ${errorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  if (entry)
    return (
      <JournalEditor
        key={entry.id}
        entry={entry}
        transactions={transactions}
        ledger={ledger}
        onBack={() => setSelected(null)}
      />
    );

  const viewToggle = (
    <div className="pf-an-bar">
      <div className="wl-seg pf-sort" role="group" aria-label={t('portfolio.journal.view')}>
        {(['list', 'stats'] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => {
              setView(v);
              if (v === 'stats') setStatsSeen(true);
            }}
          >
            {t(v === 'list' ? 'portfolio.journal.view.list' : 'portfolio.journal.view.stats')}
          </button>
        ))}
      </div>
    </div>
  );

  // Stats stays mounted once opened, so its scope, sort and coach thread survive the toggle.
  return (
    <div>
      {viewToggle}
      {statsSeen ? (
        <div className="io-enter" hidden={view !== 'stats'}>
          <JournalStats portfolio={portfolio} transactions={transactions} journal={journal} />
        </div>
      ) : null}
      {view === 'list' ? (
        <div className="io-enter">
          {journal.length === 0 ? (
            <PanelEmpty
              icon={NotebookPen}
              title="No journal entries yet"
              text="Keep a trade journal: link an entry to a buy, note why you took it, set a stop to see the result in R, and attach a chart screenshot."
              action={{
                label: 'New entry',
                icon: Plus,
                onClick: () => {
                  if (!busy) void create();
                },
              }}
            />
          ) : (
            <div className="pf-toolbar">
              <button
                type="button"
                className="io-btn io-btn-primary pf-btn"
                disabled={busy}
                onClick={() => void create()}
              >
                {busy ? <Loader2 size={14} className="io-spin" /> : <Plus size={14} />} New entry
              </button>
              {options.tags.length || options.setups.length ? (
                <select
                  className="io-input pf-sel"
                  aria-label="Filter entries"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="">All entries</option>
                  {options.setups.length ? (
                    <optgroup label="Setup">
                      {options.setups.map((s) => (
                        <option key={s} value={`setup:${s}`}>
                          {s}
                        </option>
                      ))}
                    </optgroup>
                  ) : null}
                  {options.tags.length ? (
                    <optgroup label="Tag">
                      {options.tags.map((t) => (
                        <option key={t} value={`tag:${t}`}>
                          {t}
                        </option>
                      ))}
                    </optgroup>
                  ) : null}
                </select>
              ) : null}
            </div>
          )}
          {hasPlans ? (
            <div className="pf-chips pf-status-chips" role="group" aria-label="Plan status">
              {(
                [
                  ['all', 'All'],
                  ['planned', 'Planned'],
                  ['filled', 'Filled'],
                  ['cancelled', 'Cancelled'],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  className={`pf-chip pf-chip-btn${status === v ? ' active' : ''}`}
                  aria-pressed={status === v}
                  onClick={() => setStatus(v)}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          {journal.length === 0 ? null : shown.length === 0 ? (
            <PanelEmpty
              icon={Search}
              title="No matching entries"
              text="No entries match the filter."
            />
          ) : (
            <ul className="pf-rows" aria-label="Journal entries" style={{ marginTop: 8 }}>
              {shown.map((e) => {
                const r = entryR(e.stop, e.rMultiple, e.transactionId, lots);
                return (
                  <li key={e.id}>
                    <button type="button" className="pf-entry" onClick={() => setSelected(e.id)}>
                      <span className="pf-entry-head">
                        <b>
                          {e.symbol ?? 'No symbol'}
                          {e.status ? (
                            <span className={`pf-badge pf-badge-${e.status}`}>
                              {e.status === 'planned'
                                ? 'Planned'
                                : e.status === 'filled'
                                  ? 'Filled'
                                  : 'Cancelled'}
                            </span>
                          ) : null}
                        </b>
                        <span className={`pf-r ${tone(r, 2)}`}>{fmtR(r)}</span>
                      </span>
                      <span className="pf-muted">
                        {[e.setup, fmtDate(e.createdAt)].filter(Boolean).join(' · ')}
                        {e.hasScreenshot ? ' · ' : ''}
                        {e.hasScreenshot ? <Image size={11} aria-label="Has screenshot" /> : null}
                      </span>
                      {e.status ? <span className="pf-muted">{planLine(e)}</span> : null}
                      {e.tags.length ? (
                        <span className="pf-chips">
                          {e.tags.map((t) => (
                            <span key={t} className="pf-chip">
                              {t}
                            </span>
                          ))}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
