import { getIndicator, type InstanceStatus } from '@tickerglass/indicators';
import { Database, Ellipsis, Eye, EyeOff, Settings, X } from 'lucide-react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from 'zustand';
import { LegendGroup } from '../chart/LegendGroup';
import type { ChartSession } from '../chart/session';
import { openContextMenu } from '../ui/ContextMenu';
import { DropdownMenu } from '../ui/Menu';
import { removeIndicator, toggleIndicatorVisible } from './actions';
import type { StatusLineSettings } from '../store/chartView';
import type { ChartHost } from './controller';
import { isEmptyVolume } from '../statistics/volume';
import { isVwap, lacksExtendedVolume } from './extendedVolume';
import { inputsTitle, sourceInputKey, type IndicatorState } from './model';
import { indicatorMenuItems, openIndicatorSettings, sourceMenuItems } from './menu';
import { useEffectiveInstancesOf } from './store';
import './indicators.css';

/**
 * Legend rows sit inside the chart root, whose native listeners would start a
 * pan or open the chart menu. Handle double-click (settings) and right-click
 * (study menu) here natively and keep the events away from the chart.
 */
function shieldFromChart(el: HTMLDivElement | null) {
  if (!el) return;
  const rowId = (e: Event) =>
    (e.target as HTMLElement).closest<HTMLElement>('[data-indicator-id]')?.dataset.indicatorId;
  const stop = (e: Event) => e.stopPropagation();
  const dbl = (e: MouseEvent) => {
    e.stopPropagation();
    const id = rowId(e);
    if (id && !(e.target as HTMLElement).closest('button')) openIndicatorSettings(id);
  };
  const menu = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const id = rowId(e);
    if (id) openContextMenu(e.clientX, e.clientY, indicatorMenuItems(id));
  };
  el.addEventListener('pointerdown', stop);
  el.addEventListener('dblclick', dbl);
  el.addEventListener('contextmenu', menu);
  return () => {
    el.removeEventListener('pointerdown', stop);
    el.removeEventListener('dblclick', dbl);
    el.removeEventListener('contextmenu', menu);
  };
}

type LegendChart = Pick<ChartHost, 'getLegendSlot' | 'getStudyValues' | 'store'>;

/** Study legend rows, rendered into each pane's engine legend slot. */
export function IndicatorLegends({ session }: { session: ChartSession }) {
  const { chart } = session;
  const statusLine = useStore(session.view, (s) => s.statusLine);
  const instances = useEffectiveInstancesOf(session.indicators, session.preview);
  const symbol = useStore(session.view, (s) => s.symbol);
  const status = useStore(session.indicatorRuntime, (s) => s.status);
  const notes = useStore(session.indicatorRuntime, (s) => s.notes);
  const panes = useStore(session.indicatorRuntime, (s) => s.panes);
  // Re-read last-bar values when results arrive.
  useStore(session.indicatorRuntime, (s) => s.tick);
  const crossIndex = useStore(session.info, (s) => s.crosshair?.index ?? null);
  const index = crossIndex ?? chart.store.length - 1;
  const symbolInfo = useStore(session.info, (s) => s.symbolInfo);
  const noExtendedVolume =
    instances.some((i) => isVwap(i.type)) && lacksExtendedVolume(chart.store, symbolInfo);
  const byPane = new Map<string, IndicatorState[]>();
  for (const inst of instances) {
    const pane = panes[inst.id];
    if (!pane || isEmptyVolume(symbol, inst)) continue;
    byPane.set(pane, [...(byPane.get(pane) ?? []), inst]);
  }
  return (
    <>
      {[...byPane].map(([paneId, list]) => {
        const slot = chart.getLegendSlot(paneId);
        if (!slot) return null;
        return createPortal(
          <div className="ind-legend" ref={shieldFromChart}>
            <LegendGroup label="Indicators" count={list.length}>
              {list.map((inst) => (
                <LegendRow
                  key={inst.id}
                  chart={chart}
                  inst={inst}
                  all={instances}
                  index={index}
                  status={status[inst.id]}
                  note={notes?.[inst.id]}
                  statusLine={statusLine}
                  noExtendedVolume={noExtendedVolume && isVwap(inst.type)}
                />
              ))}
            </LegendGroup>
          </div>,
          slot,
          paneId,
        );
      })}
    </>
  );
}

function LegendRow({
  chart,
  inst,
  all,
  index,
  status,
  note,
  statusLine,
  noExtendedVolume,
}: {
  chart: LegendChart;
  inst: IndicatorState;
  all: IndicatorState[];
  index: number;
  status: InstanceStatus | undefined;
  note: string | undefined;
  statusLine: StatusLineSettings;
  /** The data has no pre/post-market volume, so a VWAP is blank or flat there. */
  noExtendedVolume: boolean;
}) {
  const [moreBtn, setMoreBtn] = useState<HTMLButtonElement | null>(null);
  const [srcBtn, setSrcBtn] = useState<HTMLButtonElement | null>(null);
  const [menu, setMenu] = useState<'more' | 'source' | null>(null);
  const def = getIndicator(inst.type);
  const name = def?.shortName ?? inst.type;
  const inputs = def ? inputsTitle(def, inst.inputs, (id) => all.find((i) => i.id === id)) : '';
  const hasSource = !!def && !!sourceInputKey(def);
  const values =
    inst.visible && status?.state === 'ok' && index >= 0
      ? chart.getStudyValues(inst.id, index)
      : [];

  // The chip's dot takes the first plot's colour, so chips match their lines.
  const swatch = values[0]?.color ?? 'var(--muted)';

  let tail;
  if (!def || status?.state === 'error') {
    // No definition: the controller's reason ("Script deleted", ...) when it gave one.
    const msg = status?.state === 'error' ? status.message : def ? '' : 'Unknown indicator';
    tail = (
      <span className="ind-legend-error" title={msg}>
        {msg}
      </span>
    );
  } else if (status?.state === 'waiting') {
    const what =
      'data' in status
        ? { options: 'options', fundamentals: 'financials', orderFlow: 'order flow' }[status.data]
        : `${status.symbol ?? status.timeframe ?? ''}`;
    tail = <span className="ind-legend-muted">Loading {what}…</span>;
  } else if (!statusLine.indicatorValues) {
    tail = null;
  } else {
    tail = values.map((v) => (
      <span
        key={v.outputId}
        className="ind-legend-value"
        style={{ color: v.color }}
        title={v.title}
      >
        {v.text || '∅'}
      </span>
    ));
  }

  return (
    <div
      className={`ind-legend-row${inst.visible ? '' : ' off'}${menu ? ' menu-open' : ''}`}
      data-indicator-id={inst.id}
    >
      <span className="ind-legend-swatch" style={{ background: swatch }} aria-hidden="true" />
      {statusLine.indicatorTitles || (inputs && statusLine.indicatorInputs) ? (
        <button
          type="button"
          className="ind-legend-open"
          title={`${name} settings`}
          onClick={() => openIndicatorSettings(inst.id)}
        >
          {statusLine.indicatorTitles ? <span className="ind-legend-name">{name}</span> : null}
          {inputs && statusLine.indicatorInputs ? (
            <span className="ind-legend-inputs">{inputs}</span>
          ) : null}
        </button>
      ) : null}
      <span className="ind-legend-actions">
        <button
          type="button"
          className="ind-legend-btn"
          aria-label={inst.visible ? 'Hide' : 'Show'}
          title={inst.visible ? 'Hide' : 'Show'}
          onClick={() => toggleIndicatorVisible(inst.id)}
        >
          {inst.visible ? <Eye size={15} /> : <EyeOff size={15} />}
        </button>
        <button
          type="button"
          className="ind-legend-btn"
          aria-label="Settings"
          title="Settings"
          onClick={() => openIndicatorSettings(inst.id)}
        >
          <Settings size={15} />
        </button>
        {hasSource ? (
          <button
            ref={setSrcBtn}
            type="button"
            className="ind-legend-btn"
            aria-label="Source"
            title="Source"
            aria-haspopup="menu"
            aria-expanded={menu === 'source'}
            onClick={() => setMenu((m) => (m === 'source' ? null : 'source'))}
          >
            <Database size={15} />
          </button>
        ) : null}
        <button
          type="button"
          className="ind-legend-btn"
          aria-label="Remove"
          title="Remove"
          onClick={() => removeIndicator(inst.id)}
        >
          <X size={15} />
        </button>
        <button
          ref={setMoreBtn}
          type="button"
          className="ind-legend-btn ind-legend-more"
          aria-label="More"
          title="More"
          aria-haspopup="menu"
          aria-expanded={menu === 'more'}
          onClick={() => setMenu((m) => (m === 'more' ? null : 'more'))}
        >
          <Ellipsis size={15} />
        </button>
      </span>
      {inst.visible ? tail : null}
      {inst.visible && note && status?.state === 'ok' ? (
        <span className="ind-legend-muted">{note}</span>
      ) : null}
      {inst.visible && noExtendedVolume && status?.state === 'ok' ? (
        <span
          className="ind-legend-muted"
          title="The data source sends no volume outside regular hours, so VWAP is blank before the open and flat after the close."
        >
          No pre/post-market volume
        </span>
      ) : null}
      <DropdownMenu
        anchor={moreBtn}
        open={menu === 'more'}
        onClose={() => setMenu(null)}
        items={menu === 'more' ? indicatorMenuItems(inst.id) : []}
      />
      <DropdownMenu
        anchor={srcBtn}
        open={menu === 'source'}
        onClose={() => setMenu(null)}
        items={menu === 'source' ? sourceMenuItems(inst.id) : []}
      />
    </div>
  );
}
