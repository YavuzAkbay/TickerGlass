import type { SymbolSearchResult } from '@tickerglass/engine';
import { listIndicators } from '@tickerglass/indicators';
import {
  AlarmClock,
  ArrowRightLeft,
  ChartCandlestick,
  ChevronRight,
  Clock,
  GitCompareArrows,
  Search,
  SquareFunction,
  X,
} from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { openAlertDialog } from '../alerts/dialog/open';
import { addCompare } from '../compare/actions';
import {
  INTENT_EXAMPLES,
  parseIntents,
  type IndicatorInfo,
  type Intent,
} from '../commands/natural';
import { MAX_CHART_SYMBOL, TOO_LONG_FOR_CHART } from '../commands/core';
import { hasOperator } from '../compare/operand';
import { commands, formatShortcut, type Command } from '../commands/registry';
import { addIndicator } from '../indicators/actions';
import { isLocalSymbol, toLocalSymbol } from '../localdata/symbol';
import { useChartView } from '../store/chartView';
import { CHART_TYPE_MENU } from '../topbar/chartTypes';
import { intervalLabel } from '../topbar/intervals';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/Toast';
import { CalculationBody } from './CalculationBody';
import { SymbolRow, useDeferredEnter } from './symbolSearch';
import { symbolChoices } from './paletteSymbols';
import { useCommandList } from './useCommandList';
import { useExpressionInput } from './useExpressionInput';
import './dialogs.css';

interface Match {
  score: number;
  /** Matched character positions in the title, for highlighting. */
  positions: number[];
}

/** Subsequence fuzzy match; rewards contiguous runs and word starts. */
function fuzzyMatch(text: string, query: string): Match | null {
  const t = text.toLowerCase();
  const q = query.toLowerCase().replace(/\s+/g, '');
  if (!q) return { score: 0, positions: [] };
  // Contiguous substring wins outright (greedy subsequence would grab the "l" in
  // "toggLe" and reject "log" -> "Toggle logarithmic scale" as scattered).
  const at = t.indexOf(q);
  if (at >= 0) {
    const wordStart = at === 0 || /[\s/]/.test(t[at - 1]!);
    return {
      score: q.length * 4 + (wordStart ? 6 : 0) - at * 0.05 - t.length * 0.01,
      positions: Array.from({ length: q.length }, (_, i) => at + i),
    };
  }
  const positions: number[] = [];
  let score = 0;
  let ti = 0;
  let prev = -2;
  let strong = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return null;
    const wordStart = found === 0 || t[found - 1] === ' ' || t[found - 1] === '/';
    const contiguous = found === prev + 1;
    if (contiguous || wordStart) strong++;
    score += 1 + (contiguous ? 3 : 0) + (wordStart ? 2 : 0);
    positions.push(found);
    prev = found;
    ti = found + 1;
  }
  // Scattered letters ("scale" in "Create alert") are noise, not matches.
  if (strong < Math.ceil(q.length / 2)) return null;
  // Prefer shorter titles and earlier first matches.
  score -= (positions[0] ?? 0) * 0.05 + t.length * 0.01;
  return { score, positions };
}

function renderHighlighted(text: string, positions: number[]): ReactNode {
  if (positions.length === 0) return text;
  const set = new Set(positions);
  const out: ReactNode[] = [];
  let buf = '';
  let marked = false;
  const flush = (key: number) => {
    if (!buf) return;
    out.push(marked ? <mark key={key}>{buf}</mark> : buf);
    buf = '';
  };
  for (let i = 0; i < text.length; i++) {
    const m = set.has(i);
    if (m !== marked) {
      flush(i);
      marked = m;
    }
    buf += text[i];
  }
  flush(text.length);
  return out;
}

interface Entry {
  key: string;
  title: string;
  category: string;
  icon?: ComponentType<{ size?: number }> | undefined;
  shortcut: string;
  positions: number[];
  run: () => void;
  /** Set on symbol suggestions: drawn as a Symbol Search row. */
  result?: SymbolSearchResult;
  /** Changes the symbol, so Enter waits for suggestions that are still loading. */
  symbol?: boolean;
}

function indicatorInfos(): IndicatorInfo[] {
  return listIndicators().map((d) => ({
    id: d.id,
    name: d.name,
    shortName: d.shortName,
    numeric: Object.entries(d.inputs).flatMap(([key, def]) =>
      def.kind === 'int' || def.kind === 'float'
        ? [
            {
              key,
              label: def.label,
              kind: def.kind,
              ...(def.min !== undefined ? { min: def.min } : {}),
              ...(def.max !== undefined ? { max: def.max } : {}),
            },
          ]
        : [],
    ),
  }));
}

const CHART_TYPES = CHART_TYPE_MENU.flatMap((t) => (t ? [{ id: t.id, label: t.label }] : []));

const ALERT_WORDS = {
  crossing: 'crosses',
  crossingUp: 'crosses above',
  crossingDown: 'crosses below',
  greater: 'is above',
  less: 'is below',
} as const;

/** A palette row for a typed command ("rsi 14", "4h", ...). */
function intentEntry(intent: Intent, exec: (fn: () => void) => void): Entry {
  const base = { category: 'Run', shortcut: '', positions: [] };
  switch (intent.kind) {
    case 'interval':
      return {
        ...base,
        key: `intent:interval:${intent.interval}`,
        title: `Switch to ${intervalLabel(intent.interval)}`,
        icon: Clock,
        run: () => exec(() => commands.execute('chart.setInterval', intent.interval)),
      };
    case 'indicator': {
      const values = Object.values(intent.inputs);
      return {
        ...base,
        key: `intent:indicator:${intent.type}:${values.join(',')}`,
        title: `Add ${intent.name}${values.length ? ` (${values.join(', ')})` : ''}`,
        icon: SquareFunction,
        run: () => exec(() => void addIndicator(intent.type, { inputs: intent.inputs })),
      };
    }
    case 'compare':
      return {
        ...base,
        key: `intent:compare:${intent.symbol}`,
        title: `Compare with ${intent.symbol}`,
        icon: GitCompareArrows,
        run: () => exec(() => void addCompare(intent.symbol, 'same')),
      };
    case 'alert':
      return {
        ...base,
        key: `intent:alert:${intent.op}:${intent.price}`,
        title: `Alert when price ${ALERT_WORDS[intent.op]} ${intent.price}`,
        icon: AlarmClock,
        run: () => exec(() => openAlertDialog({ price: intent.price, op: intent.op })),
      };
    case 'chartType':
      return {
        ...base,
        key: `intent:chartType:${intent.chartType}`,
        title: `Show as ${intent.label}`,
        icon: ChartCandlestick,
        run: () => exec(() => useChartView.getState().set({ chartType: intent.chartType })),
      };
  }
}

const TICKER_RE = /^[A-Za-z0-9^][A-Za-z0-9.=^-]{0,14}$/;

/** A fully typed imported symbol (`local:acme`). */
const isTypedLocalSymbol = (q: string): boolean =>
  isLocalSymbol(q.toUpperCase()) && toLocalSymbol(q) !== null;

/** Symbols suggested below or above the commands. */
const MAX_SUGGESTIONS = 6;

const typedIntents = (q: string): Intent[] =>
  parseIntents(q, { indicators: indicatorInfos(), chartTypes: CHART_TYPES });

/**
 * Mod+K palette: fuzzy search over every visible command, plus symbol suggestions and
 * calculations (`TRY=X/AAPL`), which the arrow keys fill in.
 */
export default function CommandPalette({ onClose }: { onClose: () => void; arg?: unknown }) {
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const all = useCommandList();

  const exec = (id: string, arg?: unknown) => {
    // Close first: the command may open another dialog.
    onClose();
    commands.execute(id, arg);
  };

  const openCalculation = (symbol: string) => {
    if (symbol.length > MAX_CHART_SYMBOL) toast(TOO_LONG_FOR_CHART, 'error');
    else exec('chart.setSymbol', symbol);
  };

  const box = useExpressionInput<void>({
    input,
    filter: () => true,
    limit: MAX_SUGGESTIONS,
    // "rsi 14", or the name of a command with an operator in it ("import/export").
    isCommand: (text) =>
      typedIntents(text).length > 0 ||
      (hasOperator(text) &&
        /\w$/.test(text) &&
        all.some(
          (c) => !c.hidden && ` ${c.title.toLowerCase()}`.includes(` ${text.toLowerCase()}`),
        )),
    onOpen: openCalculation,
  });
  const { query: q, calc, search } = box;

  const matched = all
    .filter((c) => !c.hidden && (!c.searchOnly || q) && commands.isEnabled(c.id))
    .map((c) => {
      const title = fuzzyMatch(c.title, q);
      const full = title ? null : fuzzyMatch(`${c.category ?? ''} ${c.title}`, q);
      const m = title ?? (full ? { score: full.score - 2, positions: [] } : null);
      return m ? { c, m } : null;
    })
    .filter((x): x is { c: Command; m: Match } => x !== null)
    .sort((a, b) =>
      q
        ? b.m.score - a.m.score
        : (a.c.category ?? '').localeCompare(b.c.category ?? '') ||
          a.c.title.localeCompare(b.c.title),
    );

  const intents = typedIntents(q).map((i) =>
    intentEntry(i, (fn) => {
      onClose();
      fn();
    }),
  );

  const commandEntries: Entry[] = matched.map(({ c, m }) => ({
    key: c.id,
    title: c.title,
    category: c.category ?? 'General',
    icon: c.icon,
    shortcut: formatShortcut(c.shortcut),
    positions: m.positions,
    run: () => exec(c.id),
  }));
  const ticker = TICKER_RE.test(q) || isTypedLocalSymbol(q) ? q.toUpperCase() : null;
  const symbolEntries: Entry[] = symbolChoices(search.items, ticker).map((choice) => {
    const symbol = choice.result?.symbol ?? choice.typed;
    return {
      key: choice.result ? `result:${symbol}:${choice.result.exchange ?? ''}` : `symbol:${symbol}`,
      title: `Change symbol to ${symbol}`,
      category: 'Symbol',
      icon: ArrowRightLeft,
      shortcut: '',
      positions: [],
      symbol: true,
      ...(choice.result ? { result: choice.result } : {}),
      run: () => exec('chart.setSymbol', symbol),
    };
  });

  // A strong command match stays on top; otherwise the symbols lead.
  // "log" should find "Toggle logarithmic scale" before any symbol.
  const lower = q.toLowerCase();
  const wordHit = matched.some(({ c }) =>
    c.title
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .some((w) => w.startsWith(lower)),
  );
  const strong = intents.length > 0 || wordHit || (matched[0]?.m.score ?? 0) >= q.length * 3;
  // Typed commands are what the user spelled out: they lead.
  const actions: Entry[] = [...intents, ...commandEntries];
  const entries = strong ? [...actions, ...symbolEntries] : [...symbolEntries, ...actions];

  const idx = Math.max(0, Math.min(active, entries.length - 1));

  useEffect(() => {
    list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
  }, [idx, entries.length, calc, box.idx, box.rows.length]);

  /** Move the highlight to row `i`; a symbol is filled in, so an operator can follow it. */
  const goTo = (i: number) => {
    setActive(i);
    box.fillSymbol(entries[i]?.result?.symbol ?? null);
  };
  const move = (dir: 1 | -1) => {
    const n = entries.length;
    if (n === 0) return;
    // The first press takes the highlighted symbol, the next ones move on.
    if (dir === 1 && !box.filled && entries[idx]?.result) goTo(idx);
    else goTo((idx + dir + n) % n);
  };
  const pending = useDeferredEnter<'enter' | 1 | -1>(search.fresh, q, (key) => {
    if (key === 'enter') entries[idx]?.run();
    else move(key);
  });

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const n = entries.length;
    const entry = entries[idx];
    // Symbols are still loading and the highlight is (or will be) on one: wait for them.
    const wait = !search.fresh && (!entry || entry.symbol);
    const dir = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : null;
    if (dir !== null) {
      if (calc) box.move(dir);
      else if (wait) pending.defer(dir);
      else move(dir);
    } else if (e.key === 'Enter') {
      if (calc) box.submit();
      else if (wait) pending.defer('enter');
      else entry?.run();
    } else if (calc) return;
    else if (e.key === 'PageDown') goTo(Math.min(n - 1, idx + 8));
    else if (e.key === 'PageUp') goTo(Math.max(0, idx - 8));
    else return;
    e.preventDefault();
  };

  // While a symbol is filled in, the text and the highlight stay together.
  const hover = (i: number) => {
    if (!box.filled) setActive(i);
  };

  return (
    <Modal title="Command palette" onClose={onClose} width={580} top className="dlg-palette">
      <div className="dlg-search">
        <Search size={18} strokeWidth={1.8} className="dlg-search-icon" />
        <input
          ref={input}
          className="dlg-search-input"
          {...box.inputProps}
          placeholder="Type a command, symbol, company or indicator…"
          aria-label="Search commands"
          role="combobox"
          aria-expanded
          aria-controls="dlg-palette-list"
          aria-autocomplete="list"
          spellCheck={false}
          autoComplete="off"
          autoFocus
          onChange={(e) => {
            box.inputProps.onChange(e);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <kbd className="dlg-esc">Esc</kbd>
        <button
          type="button"
          className="io-icon-btn dlg-palette-close"
          aria-label="Close"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </div>
      <div ref={list} id="dlg-palette-list" className="dlg-list dlg-palette-list" role="listbox">
        {calc ? (
          <CalculationBody
            box={box}
            suggestions={box.rows.map((r, i) => (
              <SymbolRow
                key={`${r.symbol}-${i}`}
                result={r}
                query={box.term}
                active={i === box.idx}
                onHover={() => box.hover(i)}
                onSelect={() => box.pick(i)}
              />
            ))}
            onOpen={openCalculation}
          />
        ) : entries.length === 0 ? (
          <div className="dlg-empty">
            {search.loading ? 'Searching…' : <>Nothing matches &ldquo;{q}&rdquo;</>}
          </div>
        ) : (
          entries.map((e, i) => {
            if (e.result)
              return (
                <SymbolRow
                  key={e.key}
                  result={e.result}
                  query={q}
                  active={i === idx}
                  onHover={() => hover(i)}
                  onSelect={e.run}
                />
              );
            const Icon = e.icon;
            return (
              <div
                key={e.key}
                role="option"
                aria-selected={i === idx}
                data-active={i === idx || undefined}
                className={`dlg-cmdrow${i === idx ? ' active' : ''}`}
                onPointerMove={() => hover(i)}
                onClick={e.run}
              >
                <span className="dlg-cmdicon">
                  {Icon ? <Icon size={16} /> : <ChevronRight size={16} />}
                </span>
                <span className="dlg-cmdcat">{e.category}</span>
                <span className="dlg-cmdtitle">{renderHighlighted(e.title, e.positions)}</span>
                {e.shortcut ? <kbd className="dlg-kbd">{e.shortcut}</kbd> : null}
              </div>
            );
          })
        )}
      </div>
      <PaletteFooter
        onExample={(text) => {
          box.setText(text);
          setActive(0);
        }}
      />
    </Modal>
  );
}

/** Example commands to learn the grammar, plus the keys that drive the list. */
function PaletteFooter({ onExample }: { onExample: (text: string) => void }) {
  return (
    <div className="dlg-palette-foot">
      <span className="dlg-palette-try">Try</span>
      {INTENT_EXAMPLES.map((ex) => (
        <button
          key={ex}
          type="button"
          className="dlg-palette-example"
          onClick={() => onExample(ex)}
        >
          {ex}
        </button>
      ))}
      <span className="dlg-palette-keys">
        <kbd className="dlg-kbd">↑↓</kbd> move <kbd className="dlg-kbd">Enter</kbd> run
      </span>
    </div>
  );
}
