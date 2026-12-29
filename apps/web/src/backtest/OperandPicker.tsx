/** Search box over every price, chart line and indicator a rule can read. */
import { PRICE_FIELDS } from '@tickerglass/alerts';
import { listIndicators } from '@tickerglass/indicators';
import { Search } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useT } from '../i18n';
import { useIndicatorStore } from '../indicators/store';
import { useScriptsStore } from '../scripts/store';
import { useChartStore } from '../store/chart';
import { Popover } from '../ui/Popover';
import { capital, operandName } from './describe';
import { pickList, type ChartOperand, type Picked, type PickOptions } from './pickList';

function useChartOperands(): ChartOperand[] {
  const instances = useIndicatorStore((s) => s.instances);
  const chart = useChartStore((s) => s.chart);
  return useMemo(
    () =>
      instances.flatMap((inst) => {
        const data = chart?.getStudyData(inst.id);
        return (data?.spec.outputs ?? [])
          .filter((o) => o.type === 'plot' || o.type === 'shape')
          .map((o) => {
            const title = `${data!.spec.title}${o.title ? `: ${o.title}` : ''}`;
            return {
              label: title,
              operand: {
                kind: 'indicator' as const,
                instanceId: inst.id,
                type: inst.type,
                inputs: structuredClone(inst.inputs) as Record<string, unknown>,
                outputId: o.id,
                title,
              },
            };
          });
      }),
    [instances, chart],
  );
}

function PickerBody({
  mode,
  onPick,
}: {
  mode: PickOptions['mode'];
  onPick: (picked: Picked) => void;
}) {
  const t = useT();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const onChart = useChartOperands();
  // Saving a script registers its definition again: list anew.
  useScriptsStore((s) => s.scripts);
  const sections = pickList(
    {
      query,
      defs: listIndicators(),
      onChart,
      mode,
      prices: PRICE_FIELDS.map((field) => ({
        label: capital(operandName({ kind: 'price', field }, t).replace(/^the /, '')),
        operand: { kind: 'price', field },
      })),
    },
    t,
  );
  const items = sections.flatMap((s) => s.items).filter((i) => !i.disabled);
  const at = Math.min(active, items.length - 1);

  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [at, query]);

  const onKey = (e: KeyboardEvent) => {
    const to =
      e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : e.key === 'Enter' ? at : null;
    if (to === null) return;
    e.preventDefault();
    if (e.key === 'Enter') {
      const item = items[at];
      if (item) onPick(item.pick());
    } else setActive(Math.max(0, Math.min(items.length - 1, to)));
  };

  return (
    <div className="bt-picker">
      <div className="bt-search">
        <Search size={14} aria-hidden="true" />
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={items[at] ? `${id}-${at}` : undefined}
          aria-label={t('stx.pick.add')}
          placeholder={t('stx.pick.add')}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKey}
        />
      </div>
      <div ref={list} id={`${id}-list`} className="bt-found" role="listbox">
        {sections.map((s) => (
          <div key={s.key} role="group" aria-label={s.title || undefined}>
            {s.title ? <h4>{s.title}</h4> : null}
            {s.items.map((item) => {
              const n = item.disabled ? -1 : items.indexOf(item);
              return (
                <button
                  key={item.key}
                  id={n < 0 ? undefined : `${id}-${n}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  className="bt-option"
                  aria-selected={n === at && n >= 0}
                  aria-disabled={item.disabled}
                  onClick={() => !item.disabled && onPick(item.pick())}
                >
                  <span>{item.label}</span>
                  {item.hint ? <small>{item.hint}</small> : null}
                </button>
              );
            })}
          </div>
        ))}
        {sections.length ? null : (
          <p className="sx-hint bt-nothing" role="status">
            {t('stx.pick.none', { query })}
          </p>
        )}
      </div>
    </div>
  );
}

export function OperandPicker({
  anchor,
  open,
  onClose,
  mode,
  onPick,
}: {
  anchor: HTMLButtonElement | null;
  open: boolean;
  onClose: () => void;
  mode: PickOptions['mode'];
  onPick: (picked: Picked) => void;
}) {
  return (
    <Popover anchor={anchor} open={open} onClose={onClose} ignore={[anchor]} sheet>
      <PickerBody
        mode={mode}
        onPick={(picked) => {
          onPick(picked);
          onClose();
          anchor?.focus();
        }}
      />
    </Popover>
  );
}
