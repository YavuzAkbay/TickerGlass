import { ChevronDown } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useT } from '../../i18n';
import { Modal } from '../../ui/Modal';
import { DropdownMenu, type MenuItem } from '../../ui/Menu';
import { sortedLists } from '../../watchlist/model';
import { useWatchlistStore } from '../../watchlist/store';
import { MAX_SYMBOLS, parseSymbolList, universeKey } from '../server/spec';
import type { ListInfo, Universe as ScanUniverse } from '../server/types';
import { SCREENER_CLASSES, type ScreenerClass, type Universe } from '../universe/types';
import { CLASS_LABEL } from '../model';
import '../../ui/section.css';

interface Props {
  value: ScanUniverse;
  onPick: (u: ScanUniverse) => void;
  loaded: Partial<Record<ScreenerClass, Universe>>;
  /** Server lists (`/screener/lists`). */
  lists: ListInfo[];
  /** Lists / watchlists / symbols need the server scan; false in client mode (classes only). */
  serverMode: boolean;
}

/** What gets searched: one field for asset classes, index lists, watchlists and pasted symbols. */
export function UniversePicker({ value, onPick, loaded, lists, serverMode }: Props) {
  const t = useT();
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pasting, setPasting] = useState(false);
  const watchlists = useWatchlistStore((s) => s.lists);

  const [label, count] = useMemo((): [string, number | undefined] => {
    switch (value.kind) {
      case 'class':
        return [CLASS_LABEL[value.cls], loaded[value.cls]?.symbols.length];
      case 'list': {
        const list = lists.find((l) => l.id === value.id);
        return [list?.name ?? value.id, list?.count];
      }
      case 'watchlist':
        return [watchlists[value.id]?.name ?? t('scr.uni.watchlist'), undefined];
      case 'symbols':
        return [t('scr.uni.symbolsN').replace('{n}', String(value.symbols.length)), undefined];
    }
  }, [value, loaded, lists, watchlists, t]);

  const items: MenuItem[] = useMemo(() => {
    const current = universeKey(value);
    const out: MenuItem[] = SCREENER_CLASSES.map((cls) => {
      const n = loaded[cls]?.symbols.length;
      return {
        label: n === undefined ? CLASS_LABEL[cls] : `${CLASS_LABEL[cls]} (${n})`,
        checked: current === universeKey({ kind: 'class', cls }),
        onSelect: () => onPick({ kind: 'class', cls }),
      };
    });
    if (!serverMode) return out;
    if (lists.length) {
      out.push({ type: 'header', label: t('scr.uni.lists') });
      for (const l of lists)
        out.push({
          label: `${l.name} (${l.count})`,
          checked: current === `list:${l.id}`,
          onSelect: () => onPick({ kind: 'list', id: l.id }),
        });
    }
    const mine = sortedLists(watchlists);
    if (mine.length) {
      out.push({ type: 'header', label: t('scr.uni.watchlists') });
      for (const w of mine)
        out.push({
          label: w.name,
          checked: current === `watchlist:${w.id}`,
          onSelect: () => onPick({ kind: 'watchlist', id: w.id }),
        });
    }
    out.push({ type: 'separator' });
    out.push({ label: t('scr.uni.symbols'), onSelect: () => setPasting(true) });
    return out;
  }, [loaded, lists, watchlists, value, onPick, serverMode, t]);

  return (
    <>
      <button
        type="button"
        ref={setBtn}
        className="fm-btn scr-uni"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t('scx.lookIn')}: ${label}`}
        data-testid="scr-universe-btn"
        onClick={() => setOpen((o) => !o)}
      >
        <span>{label}</span>
        {count === undefined ? null : <em className="rs-num">{count}</em>}
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <DropdownMenu
        anchor={btn}
        open={open}
        onClose={() => setOpen(false)}
        items={items}
        placement="bottom-start"
      />
      {pasting ? (
        <SymbolsDialog
          initial={value.kind === 'symbols' ? value.symbols.join(' ') : ''}
          onClose={() => setPasting(false)}
          onApply={(symbols) => {
            setPasting(false);
            onPick({ kind: 'symbols', symbols });
          }}
        />
      ) : null}
    </>
  );
}

function SymbolsDialog({
  initial,
  onClose,
  onApply,
}: {
  initial: string;
  onClose: () => void;
  onApply: (symbols: string[]) => void;
}) {
  const t = useT();
  const [text, setText] = useState(initial);
  const symbols = useMemo(() => parseSymbolList(text), [text]);
  const over = symbols.length > MAX_SYMBOLS;
  return (
    <Modal
      title={t('scr.uni.symbolsTitle')}
      onClose={onClose}
      width={420}
      footer={
        <>
          <div className="io-spacer" />
          <button type="button" className="io-btn" onClick={onClose}>
            {t('scr.cancel')}
          </button>
          <button
            type="button"
            className="io-btn io-btn-primary"
            data-testid="scr-symbols-apply"
            disabled={symbols.length === 0 || over}
            onClick={() => onApply(symbols)}
          >
            {t('scr.uni.apply')}
          </button>
        </>
      }
    >
      <textarea
        className="io-input scr-symbols-text symbol-input"
        autoCapitalize="characters"
        aria-label={t('scr.uni.symbolsTitle')}
        data-testid="scr-symbols-text"
        placeholder={t('scr.uni.symbolsHint')}
        autoFocus
        rows={6}
        value={text}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
      />
      <div className={`scr-symbols-count${over ? ' over' : ''}`}>
        {t('scr.uni.symbolsCount')
          .replace('{n}', String(symbols.length))
          .replace('{max}', String(MAX_SYMBOLS))}
      </div>
    </Modal>
  );
}
