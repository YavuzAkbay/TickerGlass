/** Header button of the Ask AI panel: saved threads of the symbol (or all), open, rename, delete. */
import { History, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Popover } from '../ui/Popover';
import { Reveal } from '../ui/Reveal';
import { confirmDialog, promptName } from '../ui/Prompt';
import { Skeleton } from '../ui/Skeleton';
import {
  openConversation,
  relativeUpdated,
  removeConversation,
  removeSymbolConversations,
  renameConversation,
} from './conversations';
import { listConversations, type ConversationSummary } from './conversationsApi';
import { useAiChat, useAiPrefs } from './store';

interface Props {
  chartId: string | null;
  symbol: string | null;
  /** An answer is being written: threads cannot be swapped under it. */
  busy: boolean;
  onError: (message: string) => void;
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function HistoryMenu({ chartId, symbol, busy, onError }: Props) {
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  // The answer with the scope it was read for, so a scope switch replays the list's entrance.
  const [list, setList] = useState<{ scope: string; items: ConversationSummary[] } | null>(null);
  const items = list?.items ?? null;
  const [failed, setFailed] = useState(false);
  const saving = useAiPrefs((s) => s.saveConversations);
  const setPrefs = useAiPrefs((s) => s.set);
  const activeThread = useAiChat((s) => (chartId ? s.byChart[chartId]?.id : undefined));

  const scope = all ? undefined : (symbol ?? undefined);
  // Bumped after a rename or delete to read the list again.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    listConversations({ ...(scope ? { symbol: scope } : {}), limit: 50 }).then(
      (r) => {
        if (!live) return;
        setList({ scope: scope ?? '*', items: r.items });
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [open, scope, tick]);

  const act = async (fn: () => Promise<void>) => {
    try {
      await fn();
      setTick((n) => n + 1);
    } catch (e) {
      onError(msg(e));
    }
  };

  const rename = async (c: ConversationSummary) => {
    const title = await promptName({
      title: 'Rename chat',
      label: 'Title',
      initial: c.title,
      maxLength: 120,
    });
    if (title) await act(() => renameConversation(chartId, c.id, title));
  };
  const remove = async (c: ConversationSummary) => {
    const ok = await confirmDialog({
      title: 'Delete chat',
      message: `Delete "${c.title}"? It is removed from your saved chats.`,
      okLabel: 'Delete',
      danger: true,
    });
    if (ok) await act(() => removeConversation(chartId, c.id));
  };
  const clearSymbol = async () => {
    if (!symbol) return;
    const ok = await confirmDialog({
      title: `Delete all ${symbol} chats`,
      message: `Delete every saved chat about ${symbol}?`,
      okLabel: 'Delete all',
      danger: true,
    });
    if (!ok) return;
    await act(() => removeSymbolConversations(chartId, symbol));
  };

  return (
    <>
      <button
        ref={setBtn}
        type="button"
        className="io-icon-btn ai-bar-btn"
        aria-label="History"
        aria-expanded={open}
        data-tip={open ? undefined : 'History'}
        data-tip-side="bottom"
        onClick={() => setOpen((o) => !o)}
      >
        <History size={14} />
      </button>
      <Popover
        anchor={btn}
        open={open}
        onClose={() => setOpen(false)}
        placement="bottom-end"
        className="ai-history-pop"
        ignore={[btn]}
        sheet
      >
        <div className="ai-history" data-testid="ai-history">
          <div className="ai-history-top">
            <div className="ai-history-scope" role="group" aria-label="Show chats for">
              <button
                type="button"
                className={!all ? 'on' : ''}
                aria-pressed={!all}
                onClick={() => setAll(false)}
              >
                {symbol ?? 'This symbol'}
              </button>
              <button
                type="button"
                className={all ? 'on' : ''}
                aria-pressed={all}
                onClick={() => setAll(true)}
              >
                All symbols
              </button>
            </div>
            <label className="ai-history-save" title="Keep chats so they survive a reload">
              <input
                type="checkbox"
                checked={saving}
                onChange={(e) => setPrefs({ saveConversations: e.target.checked })}
              />
              Save chats
            </label>
          </div>
          <Reveal open={!saving}>
            <div className="ai-history-note">Saving is off: new chats are not kept.</div>
          </Reveal>
          {items === null ? (
            failed ? (
              <div className="ai-history-empty">Could not load chats.</div>
            ) : (
              <Skeleton />
            )
          ) : items.length === 0 ? (
            <div className="ai-history-empty">
              {failed ? 'Could not load chats.' : 'No saved chats yet.'}
            </div>
          ) : (
            <ul key={list?.scope} className="ai-history-list io-enter">
              {items.map((c) => (
                <li key={c.id} className={c.id === activeThread ? 'on' : ''}>
                  <button
                    type="button"
                    className="ai-history-open"
                    disabled={!chartId || busy}
                    onClick={() => {
                      if (!chartId) return;
                      setOpen(false);
                      openConversation(chartId, c.id).catch((e: unknown) => onError(msg(e)));
                    }}
                  >
                    <span className="ai-history-title">{c.title}</span>
                    <span className="ai-history-meta">
                      {all ? `${c.symbol} · ` : ''}
                      {relativeUpdated(c.updatedAt)} · {c.messageCount}{' '}
                      {c.messageCount === 1 ? 'message' : 'messages'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="ai-history-btn"
                    aria-label={`Rename ${c.title}`}
                    title="Rename"
                    onClick={() => void rename(c)}
                  >
                    <Pencil size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="ai-history-btn"
                    aria-label={`Delete ${c.title}`}
                    title="Delete"
                    onClick={() => void remove(c)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!all && symbol && items !== null && items.length > 0 && (
            <button
              type="button"
              className="ai-link ai-history-clear"
              onClick={() => void clearSymbol()}
            >
              Delete all {symbol} chats
            </button>
          )}
        </div>
      </Popover>
    </>
  );
}
