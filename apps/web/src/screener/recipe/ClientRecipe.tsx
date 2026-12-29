/** The live screener's recipe: what to search, one block per bound, then sector and exchange. */
import { Search, X } from 'lucide-react';
import { useMemo, useState, type ReactNode, type RefObject } from 'react';
import { useT, type MessageKey } from '../../i18n';
import type { LiveQuote } from '../../quotes/types';
import { countFilters, EMPTY_FILTERS, type ScreenerFilters } from '../model';
import { formatShort } from '../rules/rules';
import type { Universe, UniverseSymbol } from '../universe/types';
import { AddCondition } from './AddCondition';
import { AdvancedRow } from './AdvancedRow';
import { NarrowRow } from './NarrowRow';
import { StartFrom, type Preset } from './StartFrom';
import { formatValue, rangeWord } from './conditions';
import { ConditionCard } from './ConditionCard';
import {
  activeLive,
  applyTyped,
  liveBounds,
  liveHistogram,
  liveLeft,
  withLiveBounds,
  type LiveId,
} from './liveConditions';
import { NumFilters } from './LiveFilters';
import { parseFields } from './parse';
import { RecipePanel } from './RecipePanel';
import { conditionsKey, RANGE_WORD_KEYS } from './words';

const RANGE = ['>=', '<=', '>', '<', 'between'] as const;
const MIN_ONLY = ['>=', '>'] as const;

interface Props {
  universe: Universe;
  filters: ScreenerFilters;
  onFilters: (f: ScreenerFilters) => void;
  /** The symbols with live quotes. */
  scanned: UniverseSymbol[];
  quotes: Record<string, LiveQuote | undefined>;
  matches: number;
  /** Ctrl/Cmd+F lands here. */
  searchRef: RefObject<HTMLInputElement | null>;
  universeField: ReactNode;
  presets: readonly Preset[];
}

export function ClientRecipe({
  universe,
  filters,
  onFilters,
  scanned,
  quotes,
  matches,
  searchRef,
  universeField,
  presets,
}: Props) {
  const t = useT();
  const [exact, setExact] = useState(false);
  const { capKind } = universe;
  const capName = t(capKind === 'aum' ? 'scr.aum' : 'scr.mcap');
  const names: Record<LiveId, string> = useMemo(
    () => ({
      mcap: capName,
      last: t('scr.f.last'),
      chg1d: t('scx.changeToday'),
      volume: t('scr.volume'),
    }),
    [capName, t],
  );
  const parsable = useMemo(
    () =>
      parseFields(
        [
          { id: 'mcap', type: 'money', ops: [...MIN_ONLY], available: capKind !== null },
          { id: 'last', type: 'number', ops: [...RANGE], available: true },
          { id: 'chg1d', type: 'percent', ops: [...RANGE], available: true },
          { id: 'volume', type: 'number', ops: [...RANGE], available: true },
        ] satisfies Parameters<typeof parseFields>[0],
        (id) => names[id as LiveId],
      ),
    [capKind, names],
  );

  const active = activeLive(filters);
  const left = liveLeft(scanned, quotes, filters, capKind);
  const format = (id: LiveId, v: number) =>
    id === 'volume' ? formatShort(v) : formatValue(id === 'chg1d' ? 'percent' : 'money', v);

  const groupName = t(
    universe.groupLabel === 'sector'
      ? 'scr.sector'
      : universe.groupLabel === 'category'
        ? 'scr.category'
        : 'scr.group',
  );

  const count = countFilters(filters);
  const summary = t(conditionsKey(count, true), { n: count, m: matches });

  return (
    <RecipePanel label={t('scx.recipe')} summary={summary}>
      <div className="scr-recipe-top">
        {universeField}
        <div className="scr-filter">
          <Search size={14} aria-hidden="true" />
          <input
            ref={searchRef}
            className="io-input"
            value={filters.search}
            onChange={(e) => onFilters({ ...filters, search: e.target.value })}
            placeholder={t('scr.search')}
            aria-label={t('scr.search')}
            spellCheck={false}
            data-testid="scr-search"
          />
          {filters.search ? (
            <button
              type="button"
              className="scr-textbtn scr-filter-clear"
              aria-label={t('scr.clearSearch')}
              onClick={() => {
                onFilters({ ...filters, search: '' });
                searchRef.current?.focus();
              }}
            >
              <X size={14} />
            </button>
          ) : null}
        </div>
        <AddCondition
          fields={parsable}
          errorText={(r) =>
            r.reason === 'field'
              ? t('scx.errLiveField', { cap: capName })
              : r.reason === 'op'
                ? t('scx.errCapMin', { cap: capName })
                : null
          }
          onAdd={(c) => {
            onFilters(applyTyped(filters, c));
            return true;
          }}
        />
      </div>
      {active.length === 0 ? <StartFrom presets={presets} /> : null}
      {active.map((id) => {
        const bounds = liveBounds(filters, id);
        const word: MessageKey =
          RANGE_WORD_KEYS[rangeWord(bounds, bounds.lo !== null ? '>=' : '<=')];
        const f = (v: number | null) => (v === null ? '' : format(id, v));
        const histogram = liveHistogram(
          id,
          id === 'mcap' ? universe.symbols : scanned,
          quotes,
          capKind,
        );
        return (
          <ConditionCard
            key={id}
            testId={`scr-card-${id}`}
            name={names[id]}
            words={t(word, { v: f(bounds.lo ?? bounds.hi), lo: f(bounds.lo), hi: f(bounds.hi) })}
            left={left[id]}
            universe={scanned.length}
            onRemove={() => onFilters(withLiveBounds(filters, id, { lo: null, hi: null }))}
            slider={
              histogram
                ? {
                    histogram,
                    bounds,
                    handles: id === 'mcap' ? 'min' : 'both',
                    format: (v) => format(id, v),
                    onChange: (b) => onFilters(withLiveBounds(filters, id, b)),
                  }
                : undefined
            }
          />
        );
      })}
      {active.some((id) => id !== 'mcap') ? (
        <p className="scr-recipe-note" data-testid="scr-live-note">
          {t('scx.liveHonest', { n: scanned.length })}
        </p>
      ) : null}
      {universe.groups.length > 1 || universe.exchanges.length > 1 ? (
        <section className="scr-sec" aria-label={t('scx.narrowBy')}>
          <h3>{t('scx.narrowBy')}</h3>
          {universe.groups.length > 1 ? (
            <NarrowRow
              testId="scr-choice-group"
              name={groupName}
              options={universe.groups}
              selected={filters.group ? [filters.group] : []}
              multi={false}
              onChange={(v) => onFilters({ ...filters, group: v[0] ?? null })}
            />
          ) : null}
          {universe.exchanges.length > 1 ? (
            <NarrowRow
              testId="scr-choice-exchange"
              name={t('scr.exchange')}
              options={universe.exchanges}
              selected={filters.exchange ? [filters.exchange] : []}
              multi={false}
              onChange={(v) => onFilters({ ...filters, exchange: v[0] ?? null })}
            />
          ) : null}
        </section>
      ) : null}
      <AdvancedRow
        label={t('scr.filters')}
        count={active.length}
        open={exact}
        onToggle={() => setExact((o) => !o)}
        onClear={count > 0 ? () => onFilters({ ...EMPTY_FILTERS }) : undefined}
        testId="scr-filters-btn"
        clearTestId="scr-clear-filters"
      >
        <NumFilters universe={universe} filters={filters} onFilters={onFilters} />
      </AdvancedRow>
    </RecipePanel>
  );
}
