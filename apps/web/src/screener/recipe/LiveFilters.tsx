/** The live screener's exact-number filters, and the names of its sort presets. */
import { useState } from 'react';
import { useT, type MessageKey } from '../../i18n';
import { invalidRanges, type RangeFilter, type ScreenerFilters } from '../model';
import type { PresetId } from '../presets';
import { FilterMenu } from '../../ui/FilterMenu';
import type { Universe } from '../universe/types';

/** Preset id → i18n key. */
export const PRESET_KEYS: Record<PresetId, MessageKey> = {
  gainers: 'scr.presetGainers',
  losers: 'scr.presetLosers',
  movers: 'scr.presetMovers',
  active: 'scr.presetActive',
  volatile: 'scr.presetVolatile',
};

/** Finviz-style quick change bounds (± percent). */
const QUICK_CHG: readonly number[] = [1, 2, 5];

/** Numeric min/max filters under "More options"; commits on Enter or blur. */
export function NumFilters({
  universe,
  filters,
  onFilters,
}: {
  universe: Universe;
  filters: ScreenerFilters;
  onFilters: (f: ScreenerFilters) => void;
}) {
  const t = useT();
  const set = (patch: Partial<ScreenerFilters>) => onFilters({ ...filters, ...patch });
  const capLabel = universe.capKind === 'mcap' ? t('scr.capMinMcap') : t('scr.capMinAum');
  const conflicts = invalidRanges(filters);
  const bad = (r: RangeFilter): boolean => conflicts.includes(r);
  // A quick bound replaces the opposite one; say so before the click.
  const quick =
    filters.chgMin !== null && QUICK_CHG.includes(filters.chgMin)
      ? `up-${filters.chgMin}`
      : filters.chgMax !== null && QUICK_CHG.includes(-filters.chgMax)
        ? `down-${-filters.chgMax}`
        : '';
  const option = (value: string, text: string, clears: boolean) => ({
    value,
    label: clears && value !== quick ? t('scx.quickClears', { v: text }) : text,
  });
  const pick = ([value = '']: string[]) => {
    const n = Number(value.split('-')[1]);
    if (value === quick || !value)
      set(quick.startsWith('up') ? { chgMin: null } : { chgMax: null });
    else if (value.startsWith('up')) set({ chgMin: n, chgMax: null });
    else set({ chgMax: -n, chgMin: null });
  };
  return (
    <div className="scr-numfields" data-testid="scr-numfilters">
      <div className="sx-row">
        <span>{t('scx.quickChg')}</span>
        <FilterMenu
          label={
            quick ? `${quick.startsWith('up') ? '+' : '−'}${quick.split('-')[1]}%` : t('scx.any')
          }
          title={t('scr.quickChg')}
          active={!!quick}
          placement="bottom-end"
          testId="scr-quick"
          groups={[
            {
              id: 'quick',
              selected: [quick],
              onChange: pick,
              options: [
                ...QUICK_CHG.map((n) => option(`up-${n}`, `+${n}%`, filters.chgMax !== null)),
                ...QUICK_CHG.map((n) => option(`down-${n}`, `−${n}%`, filters.chgMin !== null)),
              ],
            },
          ]}
        />
      </div>
      <label className="sx-row">
        <span>{t('scr.priceMin')}</span>
        <NumInput
          value={filters.priceMin}
          invalid={bad('price')}
          onCommit={(v) => set({ priceMin: v })}
        />
      </label>
      <label className="sx-row">
        <span>{t('scr.priceMax')}</span>
        <NumInput
          value={filters.priceMax}
          invalid={bad('price')}
          onCommit={(v) => set({ priceMax: v })}
        />
      </label>
      <label className="sx-row">
        <span>{t('scr.chgMin')}</span>
        <NumInput
          value={filters.chgMin}
          invalid={bad('chg')}
          onCommit={(v) => set({ chgMin: v })}
          step={0.1}
        />
      </label>
      <label className="sx-row">
        <span>{t('scr.chgMax')}</span>
        <NumInput
          value={filters.chgMax}
          invalid={bad('chg')}
          onCommit={(v) => set({ chgMax: v })}
          step={0.1}
        />
      </label>
      <label className="sx-row">
        <span>{t('scr.volMin')}</span>
        <NumInput
          value={filters.volMin}
          invalid={bad('vol')}
          onCommit={(v) => set({ volMin: v })}
        />
      </label>
      <label className="sx-row">
        <span>{t('scr.volMax')}</span>
        <NumInput
          value={filters.volMax}
          invalid={bad('vol')}
          onCommit={(v) => set({ volMax: v })}
        />
      </label>
      <label className="sx-row">
        <span>{capLabel}</span>
        <NumInput value={filters.capMin} onCommit={(v) => set({ capMin: v })} />
      </label>
      {conflicts.length ? (
        <div className="scr-numerror" role="alert" data-testid="scr-range-error">
          {conflicts.map((r) => (
            <div key={r}>{t('scr.rangeConflict').replace('{filter}', RANGE_LABEL(t, r))}</div>
          ))}
        </div>
      ) : null}
      <button
        type="button"
        className="scr-textbtn scr-numfields-clear"
        onClick={() =>
          onFilters({
            ...filters,
            priceMin: null,
            priceMax: null,
            chgMin: null,
            chgMax: null,
            volMin: null,
            volMax: null,
            capMin: null,
          })
        }
      >
        {t('scr.clearFilters')}
      </button>
    </div>
  );
}

const RANGE_LABEL = (t: (key: MessageKey) => string, r: RangeFilter): string =>
  t(r === 'price' ? 'scr.rangePrice' : r === 'chg' ? 'scr.rangeChg' : 'scr.rangeVol');

/** Number input that commits a parsed value (empty = no bound). */
function NumInput({
  value,
  onCommit,
  step,
  invalid,
}: {
  value: number | null;
  onCommit: (v: number | null) => void;
  step?: number;
  /** The pair this bound belongs to has min > max. */
  invalid?: boolean;
}) {
  const [text, setText] = useState(value === null ? '' : String(value));
  // A card can change the bound while this is open: follow it.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setText(value === null ? '' : String(value));
  }
  const commit = () => {
    const trimmed = text.trim();
    if (!trimmed) {
      if (value !== null) onCommit(null);
      return;
    }
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n === value) {
      setText(value === null ? '' : String(value));
      return;
    }
    onCommit(n);
  };
  return (
    <input
      className={`io-input scr-numinput rs-num${invalid ? ' invalid' : ''}`}
      aria-invalid={invalid || undefined}
      type="number"
      step={step}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commit();
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}
