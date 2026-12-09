import {
  USER_SCRIPT_PREFIX,
  getIndicator,
  isOutputRef,
  isPriceSource,
  isUserScriptType,
  listIndicators,
  scriptIdOf,
  type AnyIndicatorDefinition,
  type IndicatorCategory,
  type InputDef,
  type InputValueMap,
  type OutputSourceRef,
} from '@tickerglass/indicators';
import {
  Activity,
  ArrowLeftRight,
  ChartColumn,
  ChartSpline,
  Check,
  Code,
  Gauge,
  Landmark,
  Layers,
  Pencil,
  Plus,
  Search,
  Settings,
  Spline,
  Star,
  Trash2,
  TrendingUp,
  Waves,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useHistory, type UndoEntry } from '../commands/history';
import { useT } from '../i18n';
import { addIndicator, removeIndicator } from '../indicators/actions';
import { openIndicatorSettings, openScriptEditor } from '../indicators/menu';
import {
  SOURCE_LABELS,
  createInstance,
  outputRefLabel,
  sourceInputKey,
  studyTitle,
  type IndicatorState,
} from '../indicators/model';
import { useIndicatorPrefs, useIndicatorStore } from '../indicators/store';
import { useScriptsStore } from '../scripts/store';
import { Modal } from '../ui/Modal';
import { useIsMobile } from '../ui/useMediaQuery';
import { staggerIndex, useStagger } from '../ui/useStagger';
import { IndicatorPreview, useChartSample, type ChartSample } from './IndicatorPreview';
import './dialogs.css';
import './indicatorPicker.css';

type CategoryId = 'starred' | 'onchart' | 'custom' | 'builtin' | IndicatorCategory;

interface Category {
  id: CategoryId;
  label: string;
  icon: LucideIcon;
  empty: string;
}

/** Canonical category order of the rail and of grouped views. */
const CATEGORIES: { id: IndicatorCategory; label: string; icon: LucideIcon }[] = [
  { id: 'movingAverage', label: 'Moving averages', icon: Spline },
  { id: 'trend', label: 'Trend', icon: TrendingUp },
  { id: 'momentum', label: 'Momentum', icon: Activity },
  { id: 'volatility', label: 'Volatility', icon: Gauge },
  { id: 'bands', label: 'Channels', icon: ArrowLeftRight },
  { id: 'volume', label: 'Volume', icon: ChartColumn },
  { id: 'other', label: 'Other', icon: Waves },
  { id: 'financials', label: 'Financials', icon: Landmark },
];
const CATEGORY = new Map(CATEGORIES.map((c) => [c.id, c]));

const PERSONAL: Category[] = [
  { id: 'builtin', label: 'All', icon: ChartSpline, empty: 'No indicators are registered.' },
  {
    id: 'starred',
    label: 'Starred',
    icon: Star,
    empty: 'Click the star on any row to keep it here.',
  },
  {
    id: 'onchart',
    label: 'On chart',
    icon: Layers,
    empty: 'Nothing is on the chart yet. Pick an indicator and press Enter.',
  },
  { id: 'custom', label: 'Custom', icon: Code, empty: 'Your own scripts will be listed here.' },
];

/** Recents pinned atop the All list. Fewer than the store cap to keep it a shortcut, not a list. */
const RECENTS_SHOWN = 6;
/** Settings listed in the detail pane before "and N more". */
const SETTINGS_SHOWN = 6;
const PAGE = 8;

interface Section {
  key: string;
  title: string;
  defs: AnyIndicatorDefinition[];
}

/** Groups defs by category, keeping the canonical category order. */
export function groupByCategory(defs: AnyIndicatorDefinition[]): Section[] {
  return CATEGORIES.map((c) => ({
    key: c.id,
    title: c.label,
    defs: defs.filter((d) => d.category === c.id),
  })).filter((s) => s.defs.length > 0);
}

/**
 * Sections for the current view: Starred groups under category headers and the
 * recents shortcut sits atop the All list. Search results (ranked) and single
 * categories stay flat.
 */
export function buildSections(opts: {
  q: string;
  cat: CategoryId;
  defs: AnyIndicatorDefinition[];
  recents: readonly string[];
}): Section[] {
  const { q, cat, defs, recents } = opts;
  if (q) return [];
  if (cat === 'starred') return groupByCategory(defs);
  if (cat !== 'builtin') return [];
  const byId = new Map(defs.map((d) => [d.id, d]));
  const recentDefs = recents
    .map((t) => byId.get(t))
    .filter((d): d is AnyIndicatorDefinition => Boolean(d))
    .slice(0, RECENTS_SHOWN);
  if (recentDefs.length === 0) return [];
  const rest = defs.filter((d) => !recentDefs.some((r) => r.id === d.id));
  return [
    { key: 'recent', title: 'Recently added', defs: recentDefs },
    { key: 'all', title: 'Everything else', defs: rest },
  ];
}

const wordsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

/** Case-insensitive match of every query word against name, short name, id and keywords. */
export function matchesQuery(def: AnyIndicatorDefinition, query: string): boolean {
  const hay = [def.name, def.shortName, def.id, ...(def.keywords ?? [])].join(' ').toLowerCase();
  return wordsOf(query).every((w) => hay.includes(w));
}

/** How well `def` answers `query` (lower is better); null when it does not match. */
function searchRank(def: AnyIndicatorDefinition, query: string): number | null {
  const words = wordsOf(query);
  const q = words.join(' ');
  const name = def.name.toLowerCase();
  const short = def.shortName.toLowerCase();
  if (short === q || name === q || def.id === q) return 0;
  if (short.startsWith(q)) return 1;
  if (name.startsWith(q)) return 2;
  const nameWords = name.split(/[^a-z0-9%]+/);
  if (words.every((w) => nameWords.some((n) => n.startsWith(w)))) return 3;
  if (words.every((w) => `${name} ${short}`.includes(w))) return 4;
  if (matchesQuery(def, query)) return 5;
  // Last resort: what it is for ("overbought"). Short words would match everything.
  const hay = [def.name, def.shortName, ...(def.keywords ?? []), def.description ?? '']
    .join(' ')
    .toLowerCase();
  return words.every((w) => w.length >= 4 && hay.includes(w)) ? 6 : null;
}

/** Matches of `query`, best first, so Enter adds the obvious one. */
export function searchIndicators(
  defs: AnyIndicatorDefinition[],
  query: string,
): AnyIndicatorDefinition[] {
  return defs
    .flatMap((def) => {
      const rank = searchRank(def, query);
      return rank === null ? [] : [{ def, rank }];
    })
    .sort((a, b) => a.rank - b.rank || a.def.name.localeCompare(b.def.name))
    .map((m) => m.def);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Marks query words inside `text`; with a capture group, odd split parts are matches. */
export function highlightMatch(text: string, words: string[]): ReactNode {
  if (words.length === 0) return text;
  const parts = text.split(new RegExp(`(${words.map(escapeRe).join('|')})`, 'ig'));
  if (parts.length === 1) return text;
  return parts.map((p, i) => (i % 2 === 1 ? <mark key={i}>{p}</mark> : p));
}

/** The description without a leading "Full Name: ", which a row already shows. */
export function summaryOf(description: string): string {
  const rest = description.replace(/^[A-Z][^:.;,]{1,44}: /, '');
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

function sourceArg(arg: unknown): OutputSourceRef | null {
  const s = (arg as { sourceOf?: unknown } | undefined)?.sourceOf;
  return isOutputRef(s) ? s : null;
}

interface Added {
  name: string;
  /** The undo step of the add, so "Undo" never reverts something else. */
  entry: UndoEntry | undefined;
}

/** Indicator picker: search, categories, preview; Enter or click adds to the chart. */
export default function IndicatorsDialog({ onClose, arg }: { onClose: () => void; arg?: unknown }) {
  const sourceOf = sourceArg(arg);
  const t = useT();
  const mobile = useIsMobile();
  const favorites = useIndicatorPrefs((s) => s.favorites);
  const toggleFavorite = useIndicatorPrefs((s) => s.toggleFavorite);
  // As it was on opening: adding must not reshuffle the list under the pointer.
  const [recents] = useState(() => useIndicatorPrefs.getState().recents);
  const instances = useIndicatorStore((s) => s.instances);
  const lastStep = useHistory((s) => s.past.at(-1));
  // Scripts changing (saved, deleted) re-registers their definitions: list again.
  const scripts = useScriptsStore((s) => s.scripts);
  const sample = useChartSample();
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState<CategoryId>('builtin');
  const [active, setActive] = useState(0);
  const [flash, setFlash] = useState<string | null>(null);
  const [added, setAdded] = useState<Added | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);

  const all = useMemo(
    () =>
      listIndicators()
        .filter((d) => !sourceOf || (sourceInputKey(d) && !isUserScriptType(d.id)))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [sourceOf],
  );

  const onChart = useMemo(() => {
    const m = new Map<string, IndicatorState[]>();
    for (const i of instances) m.set(i.type, [...(m.get(i.type) ?? []), i]);
    return m;
  }, [instances]);

  const q = query.trim();
  const words = useMemo(() => wordsOf(q), [q]);

  const defs = useMemo(() => {
    if (q) return searchIndicators(all, q);
    if (cat === 'builtin') return all;
    if (cat === 'starred') return all.filter((d) => favorites.includes(d.id));
    if (cat === 'onchart') return all.filter((d) => onChart.has(d.id));
    if (cat === 'custom') return all.filter((d) => isUserScriptType(d.id));
    return all.filter((d) => d.category === cat);
  }, [q, cat, all, favorites, onChart]);

  // Only the opening of the dialog staggers; searching and category changes stay instant.
  const stagger = useStagger();
  const sections = useMemo(() => buildSections({ q, cat, defs, recents }), [q, cat, defs, recents]);

  // Flat rows for keyboard navigation: sections flattened, or the plain list.
  const rows = useMemo(
    () => (sections.length ? sections.flatMap((s) => s.defs) : defs),
    [sections, defs],
  );
  const rowIndex = useMemo(() => new Map(rows.map((d, i) => [d, i])), [rows]);
  const idx = Math.max(0, Math.min(active, rows.length - 1));
  const sel = rows[idx] ?? null;
  // The pane follows a beat behind: computing a preview must never hold up the list.
  const shown = useDeferredValue(sel);
  // Scripts that cannot run (no valid manifest) have no definition, but must stay reachable for editing.
  const broken =
    cat === 'custom' && !q && !sourceOf
      ? scripts.filter((s) => !getIndicator(USER_SCRIPT_PREFIX + s.id))
      : [];

  const counts = useMemo(() => {
    const m = new Map<CategoryId, number>();
    m.set('builtin', all.length);
    for (const d of all) m.set(d.category, (m.get(d.category) ?? 0) + 1);
    m.set('starred', all.filter((d) => favorites.includes(d.id)).length);
    m.set('onchart', all.filter((d) => onChart.has(d.id)).length);
    m.set('custom', all.filter((d) => isUserScriptType(d.id)).length);
    return m;
  }, [all, favorites, onChart]);

  /** Back to the top of a new list. */
  const resetList = () => {
    setActive(0);
    if (listRef.current) listRef.current.scrollTop = 0;
  };
  const clearQuery = () => {
    setQuery('');
    resetList();
    inputRef.current?.focus();
  };
  const selectCategory = (id: CategoryId) => {
    setCat(id);
    setQuery('');
    resetList();
    // Keep the keyboard working; on phones focusing would pop up the keyboard.
    if (!mobile) inputRef.current?.focus();
  };

  const add = (def: AnyIndicatorDefinition, close = false) => {
    const id = sourceOf ? addIndicator(def.id, { sourceOf }) : addIndicator(def.id);
    if (!id) return;
    // Indicator-on-indicator adds one; the plain picker stays open.
    if (sourceOf || close) return onClose();
    setAdded({ name: def.shortName, entry: useHistory.getState().past.at(-1) });
    setFlash(def.id);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 1200);
  };

  const moveTo = (next: number) => {
    setActive(next);
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${next}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const n = rows.length;
    if (e.key === 'ArrowDown') moveTo(n ? (idx + 1) % n : 0);
    else if (e.key === 'ArrowUp') moveTo(n ? (idx - 1 + n) % n : 0);
    else if (e.key === 'PageDown') moveTo(Math.max(0, Math.min(n - 1, idx + PAGE)));
    else if (e.key === 'PageUp') moveTo(Math.max(0, idx - PAGE));
    else if (e.key === 'Enter') {
      if (sel) add(sel, e.metaKey || e.ctrlKey);
    } else return;
    e.preventDefault();
  };

  const current = [...PERSONAL, ...CATEGORIES].find((c) => c.id === cat);

  const row = (d: AnyIndicatorDefinition) => (
    <Row
      key={d.id}
      def={d}
      index={rowIndex.get(d) ?? 0}
      stg={staggerIndex(stagger, rowIndex.get(d) ?? 0)}
      active={rowIndex.get(d) === idx}
      flash={flash === d.id}
      fav={favorites.includes(d.id)}
      onChart={onChart.get(d.id)?.length ?? 0}
      words={words}
      onHover={setActive}
      onAdd={add}
      onToggleFavorite={toggleFavorite}
    />
  );

  let body: ReactNode;
  if (rows.length === 0 && broken.length === 0) {
    const Icon = current?.icon ?? ChartSpline;
    body = (
      <div className="dlg-emptystate">
        <Icon size={36} strokeWidth={1.3} className="dlg-emptystate-icon" />
        <h3>{q ? `No results for "${q}"` : (current?.label ?? '')}</h3>
        <p>
          {q
            ? 'Try another name or abbreviation.'
            : (PERSONAL.find((c) => c.id === cat)?.empty ?? 'No indicators in this category.')}
        </p>
        {q ? (
          <button type="button" className="io-btn" onClick={clearQuery}>
            Clear search
          </button>
        ) : null}
      </div>
    );
  } else {
    body = (
      <>
        {sections.length
          ? sections.map((s) => (
              <section key={s.key} className="ind-sec">
                <div className="ind-sec-head">
                  {s.title}
                  <span className="ind-sec-count">{s.defs.length}</span>
                </div>
                {s.defs.map(row)}
              </section>
            ))
          : defs.map(row)}
        {broken.map((s) => (
          <div key={s.id} className="ind-row-broken">
            <span className="ind-row-name">{s.name}</span>
            <span className="ind-row-short">has errors</span>
            <button
              type="button"
              className="ind-edit"
              aria-label={`Edit script ${s.name}`}
              title="Edit script"
              onClick={() => openScriptEditor(s.id)}
            >
              <Pencil size={15} />
            </button>
          </div>
        ))}
      </>
    );
  }

  const railItem = (c: { id: CategoryId; label: string; icon: LucideIcon }) => {
    const Icon = c.icon;
    const count = counts.get(c.id);
    const on = cat === c.id && !q;
    return (
      <button
        key={c.id}
        type="button"
        className={`dlg-side-item${on ? ' active' : ''}`}
        aria-current={on ? 'true' : undefined}
        onClick={() => selectCategory(c.id)}
      >
        <Icon size={16} strokeWidth={1.7} />
        <span>{c.label}</span>
        {count ? <span className="dlg-side-count">{count}</span> : null}
      </button>
    );
  };

  const title = sourceOf ? 'Add indicator on' : 'Indicators';

  return (
    <Modal title={title} onClose={onClose} width={1000} className="dlg-picker indp" dim={false}>
      <div className="indp-top">
        <Search size={19} strokeWidth={1.8} className="indp-top-icon" />
        <input
          ref={inputRef}
          className="indp-search"
          value={query}
          placeholder={`Search ${all.length} indicators`}
          aria-label="Search indicators"
          aria-controls="indp-list"
          aria-activedescendant={sel ? `indp-opt-${sel.id}` : undefined}
          spellCheck={false}
          autoComplete="off"
          autoFocus
          onChange={(e) => {
            setQuery(e.target.value);
            resetList();
          }}
          onKeyDown={onKeyDown}
        />
        {query ? (
          <button type="button" className="indp-clear" onClick={clearQuery}>
            Clear
          </button>
        ) : null}
        <button
          type="button"
          className="io-icon-btn indp-close"
          aria-label={t('modal.close')}
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </div>
      {sourceOf ? (
        <div className="ind-picker-note">
          Adding on top of{' '}
          <b>{outputRefLabel(sourceOf, (id) => instances.find((i) => i.id === id))}</b>
        </div>
      ) : null}
      <div className="dlg-picker-body">
        <nav className="dlg-side" aria-label="Indicator categories" onMouseDown={keepFocus}>
          <div className="dlg-side-group">{PERSONAL.map(railItem)}</div>
          <div className="dlg-side-group">
            <div className="dlg-side-title">Categories</div>
            {CATEGORIES.filter((c) => counts.has(c.id)).map(railItem)}
          </div>
        </nav>
        <div
          ref={listRef}
          id="indp-list"
          className="dlg-picker-content ind-list"
          role="listbox"
          aria-label="Indicators"
          onMouseDown={keepFocus}
        >
          {cat === 'custom' && !q && !sourceOf ? (
            <div className="ind-scripts-head">
              <button type="button" className="io-btn" onClick={() => openScriptEditor()}>
                <Plus size={14} />
                New script
              </button>
            </div>
          ) : null}
          {body}
        </div>
        <DetailPane
          def={shown}
          sample={sample}
          fav={shown ? favorites.includes(shown.id) : false}
          added={shown !== null && flash === shown.id}
          instances={instances}
          onChart={shown ? (onChart.get(shown.id) ?? []) : []}
          onAdd={add}
          onToggleFavorite={toggleFavorite}
          onSettings={(id) => {
            onClose();
            openIndicatorSettings(id);
          }}
        />
      </div>
      <div className="dlg-hints indp-foot">
        <div className="indp-status" role="status">
          {added ? (
            <>
              <Check size={14} strokeWidth={2.2} />
              Added {added.name} to the chart
              {added.entry && added.entry === lastStep ? (
                <button
                  type="button"
                  className="dlg-link"
                  onClick={() => {
                    useHistory.getState().undo();
                    setAdded(null);
                    setFlash(null);
                  }}
                >
                  Undo
                </button>
              ) : null}
            </>
          ) : null}
        </div>
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> move
        </span>
        <span>
          <kbd>Enter</kbd> add
        </span>
        {sourceOf ? null : (
          <span>
            <kbd>{isMac() ? '⌘' : 'Ctrl'}</kbd>
            <kbd>Enter</kbd> add and close
          </span>
        )}
        <span>
          <kbd>Esc</kbd> close
        </span>
      </div>
    </Modal>
  );
}

/** Clicking around the dialog leaves the caret in the search field. */
function keepFocus(e: MouseEvent) {
  e.preventDefault();
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iP(hone|ad)/.test(navigator.platform);

interface RowProps {
  def: AnyIndicatorDefinition;
  index: number;
  active: boolean;
  flash: boolean;
  fav: boolean;
  onChart: number;
  words: string[];
  onHover: (index: number) => void;
  onAdd: (def: AnyIndicatorDefinition) => void;
  onToggleFavorite: (type: string) => void;
  /** First-appearance stagger position (only while the dialog is opening). */
  stg?: number | undefined;
}

/** One picker row: category tile, name and summary, on-chart badge, star, add. */
function Row({
  def,
  index,
  active,
  flash,
  fav,
  onChart,
  words,
  onHover,
  onAdd,
  onToggleFavorite,
  stg,
}: RowProps) {
  const script = isUserScriptType(def.id);
  const Icon = script ? Code : (CATEGORY.get(def.category)?.icon ?? ChartSpline);
  return (
    <div
      id={`indp-opt-${def.id}`}
      data-index={index}
      data-stg={stg === undefined ? undefined : ''}
      style={stg === undefined ? undefined : ({ '--i': stg } as CSSProperties)}
      role="option"
      aria-selected={active}
      className={`ind-row${active ? ' active' : ''}${flash ? ' ind-row-added' : ''}`}
      // Move, not enter: scrolling with the keys must not hand the highlight to the pointer.
      onPointerMove={active ? undefined : () => onHover(index)}
      onClick={() => onAdd(def)}
    >
      <span className="indp-tile" aria-hidden="true">
        <Icon size={15} strokeWidth={1.8} />
      </span>
      <span className="indp-row-text">
        <span className="indp-row-title">
          <span className="ind-row-name">{highlightMatch(def.name, words)}</span>
          {def.shortName !== def.name ? (
            <span className="ind-row-short">{highlightMatch(def.shortName, words)}</span>
          ) : null}
        </span>
        {def.description ? (
          <span className="indp-row-sum">{highlightMatch(summaryOf(def.description), words)}</span>
        ) : null}
      </span>
      {onChart > 0 ? (
        <span className="ind-onchart" title={`${onChart} on chart`}>
          {onChart > 1 ? `${onChart} on chart` : 'On chart'}
        </span>
      ) : null}
      {script ? (
        <button
          type="button"
          className="ind-edit"
          aria-label={`Edit script ${def.name}`}
          title="Edit script"
          onClick={(e) => {
            e.stopPropagation();
            openScriptEditor(scriptIdOf(def.id));
          }}
        >
          <Pencil size={15} />
        </button>
      ) : null}
      <button
        type="button"
        className={`ind-star${fav ? ' on' : ''}`}
        aria-label={fav ? `Remove ${def.name} from favorites` : `Add ${def.name} to favorites`}
        aria-pressed={fav}
        onClick={(e) => {
          e.stopPropagation();
          onToggleFavorite(def.id);
        }}
      >
        <Star size={15} fill={fav ? 'currentColor' : 'none'} />
      </button>
      <span className="indp-add" aria-hidden="true">
        {flash ? <Check size={15} strokeWidth={2.4} /> : <Plus size={15} strokeWidth={2.2} />}
      </span>
    </div>
  );
}

function settingValue(d: InputDef, v: InputValueMap[string], instances: IndicatorState[]): string {
  if (isOutputRef(v)) return outputRefLabel(v, (id) => instances.find((i) => i.id === id));
  if (d.kind === 'bool') return v ? 'On' : 'Off';
  if (d.kind === 'enum') return d.optionLabels?.[String(v)] ?? String(v);
  if (d.kind === 'source' && isPriceSource(v)) return SOURCE_LABELS[v];
  if (d.kind === 'timeframe') return v === '' ? 'Chart' : v === 'auto' ? 'Auto' : String(v);
  if (d.kind === 'time')
    return v ? new Date(Number(v) * 1000).toISOString().slice(0, 10) : 'Automatic';
  return String(v);
}

interface DetailProps {
  def: AnyIndicatorDefinition | null;
  sample: ChartSample | null;
  fav: boolean;
  added: boolean;
  instances: IndicatorState[];
  onChart: IndicatorState[];
  onAdd: (def: AnyIndicatorDefinition) => void;
  onToggleFavorite: (type: string) => void;
  onSettings: (instanceId: string) => void;
}

/** Right pane for the highlighted indicator: preview, description, settings, actions. */
function DetailPane(props: DetailProps) {
  const { def, sample, fav, added, instances, onChart, onAdd, onToggleFavorite, onSettings } =
    props;
  return (
    <aside className="ind-detail" aria-label="Indicator details" onMouseDown={keepFocus}>
      {def ? (
        <>
          <Details
            def={def}
            sample={sample}
            instances={instances}
            onChart={onChart}
            onSettings={onSettings}
          />
          <div className="ind-detail-foot">
            <button
              type="button"
              className={`ind-star ind-detail-star${fav ? ' on' : ''}`}
              aria-label={
                fav ? `Remove ${def.name} from favorites` : `Add ${def.name} to favorites`
              }
              aria-pressed={fav}
              onClick={() => onToggleFavorite(def.id)}
            >
              <Star size={16} fill={fav ? 'currentColor' : 'none'} />
            </button>
            <button
              type="button"
              className="io-btn io-btn-primary ind-detail-add"
              onClick={() => onAdd(def)}
            >
              {added ? (
                <>
                  <Check size={15} strokeWidth={2.4} /> Added
                </>
              ) : onChart.length ? (
                'Add another'
              ) : (
                'Add to chart'
              )}
            </button>
          </div>
        </>
      ) : (
        <div className="ind-detail-empty">Select an indicator to preview it here.</div>
      )}
    </aside>
  );
}

function Details({
  def,
  sample,
  instances,
  onChart,
  onSettings,
}: {
  def: AnyIndicatorDefinition;
  sample: ChartSample | null;
  instances: IndicatorState[];
  onChart: IndicatorState[];
  onSettings: (instanceId: string) => void;
}) {
  const defaults = useIndicatorPrefs((s) => s.defaults[def.id]);
  // The instance an add would create now (including "Save as default" settings).
  const draft = useMemo(() => {
    try {
      return createInstance(def, defaults);
    } catch {
      return null;
    }
  }, [def, defaults]);
  const settings = Object.entries(def.inputs).filter(([, d]) => d.kind !== 'color');
  const lookup = (id: string) => instances.find((i) => i.id === id);
  return (
    <div className="ind-detail-body">
      <h3 className="ind-detail-name">{def.name}</h3>
      <div className="ind-detail-meta">
        <span className="ind-detail-chip">{CATEGORY.get(def.category)?.label}</span>
        <span className="ind-detail-chip">{def.overlay ? 'Over price' : 'Own pane'}</span>
        {def.scaleRange ? (
          <span className="ind-detail-chip">
            Scale {def.scaleRange.min} to {def.scaleRange.max}
          </span>
        ) : null}
        {def.usesFundamentals ? (
          <span className="ind-detail-chip">Quarterly or annual data</span>
        ) : null}
        {def.usesOptions ? <span className="ind-detail-chip">Options data</span> : null}
      </div>
      {draft ? (
        <IndicatorPreview def={def} inputs={draft.inputs} styles={draft.styles} sample={sample} />
      ) : null}
      <p className="ind-detail-desc">
        {def.description ? summaryOf(def.description) : 'No description yet.'}
      </p>
      {onChart.length ? (
        <div className="indp-block">
          <h4>On this chart</h4>
          <ul className="indp-instances">
            {onChart.map((i) => {
              const label = studyTitle(def, i.inputs, lookup);
              return (
                <li key={i.id}>
                  <span>{label}</span>
                  <button
                    type="button"
                    className="ind-edit"
                    aria-label={`Settings of ${label}`}
                    title="Settings"
                    onClick={() => onSettings(i.id)}
                  >
                    <Settings size={14} />
                  </button>
                  <button
                    type="button"
                    className="ind-edit"
                    aria-label={`Remove ${label} from chart`}
                    title="Remove from chart"
                    onClick={() => removeIndicator(i.id)}
                  >
                    <Trash2 size={14} />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {draft && settings.length ? (
        <div className="indp-block">
          <h4>Starts with</h4>
          <dl className="indp-settings">
            {settings.slice(0, SETTINGS_SHOWN).map(([key, d]) => (
              <div key={key}>
                <dt>{d.label}</dt>
                <dd>{settingValue(d, draft.inputs[key]!, instances)}</dd>
              </div>
            ))}
          </dl>
          {settings.length > SETTINGS_SHOWN ? (
            <p className="indp-more">
              {settings.length - SETTINGS_SHOWN} more in settings after adding.
            </p>
          ) : null}
        </div>
      ) : null}
      {isUserScriptType(def.id) ? (
        <button
          type="button"
          className="io-btn ind-detail-edit"
          onClick={() => openScriptEditor(scriptIdOf(def.id))}
        >
          <Pencil size={14} />
          Edit script
        </button>
      ) : null}
    </div>
  );
}
