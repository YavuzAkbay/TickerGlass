import { CanvasLayer } from './render/canvas';
import type { PaneSeries } from './render/series';
import { PriceScale } from './scale/price-scale';

let nextPaneId = 1;

/** One horizontal chart area with its own price scale and series. */
export class Pane {
  readonly id: string;
  readonly el: HTMLDivElement;
  readonly axisEl: HTMLDivElement;
  /** Legend container: engine-written info line, then the app-owned compare and study slots. */
  readonly legendEl: HTMLDivElement;
  /** Written by the engine (symbol/OHLC line, non-study series). */
  readonly legendInfo: HTMLDivElement;
  /** Owned by the app (compare overlay rows); the engine never writes it. */
  /** App-owned block above the legend text (the symbol card on the main pane). Like the legend
   * text it lets pointer events through to the chart; the app enables them on its controls. */
  readonly legendHeader: HTMLDivElement;
  readonly legendCompare: HTMLDivElement;
  /** Owned by the app (study legend rows); the engine never writes it. */
  readonly legendSlot: HTMLDivElement;
  readonly bg: CanvasLayer;
  /** Main pane only: order book depth, above the grid and below the candles. */
  readonly depth: CanvasLayer | null;
  readonly main: CanvasLayer;
  readonly overlay: CanvasLayer;
  readonly axisMain: CanvasLayer;
  readonly axisOverlay: CanvasLayer;
  readonly priceScale = new PriceScale();
  readonly series: PaneSeries[] = [];
  /** Relative height (stretch factor). */
  ratio: number;
  collapsed = false;
  /** Decimals for this pane's labels, derived from the current tick step. */
  labelDecimals = 2;
  /** Pane-relative y of each tick label drawn on the price axis. */
  tickYs: number[] = [];
  // Layout result (CSS px, relative to chart root).
  top = 0;
  height = 0;

  constructor(root: HTMLElement, ratio: number, id?: string) {
    this.id = id ?? `pane-${nextPaneId++}`;
    this.ratio = ratio;
    this.el = div(root, 'io-pane');
    this.axisEl = div(root, 'io-axis io-price-axis');
    this.bg = new CanvasLayer(this.el, 1);
    // Same z-index as the grid: document order puts it on top of it.
    this.depth = this.id === 'main' ? new CanvasLayer(this.el, 1) : null;
    this.main = new CanvasLayer(this.el, 2);
    this.overlay = new CanvasLayer(this.el, 3);
    this.axisMain = new CanvasLayer(this.axisEl, 1);
    this.axisOverlay = new CanvasLayer(this.axisEl, 2);
    this.legendEl = div(this.el, 'io-legend');
    this.legendHeader = div(this.legendEl, 'io-legend-header');
    this.legendInfo = div(this.legendEl, 'io-legend-info');
    this.legendCompare = div(this.legendEl, 'io-legend-compare');
    this.legendSlot = div(this.legendEl, 'io-legend-slot');
  }

  layout(left: number, top: number, width: number, height: number, axisWidth: number, dpr: number) {
    this.top = top;
    this.height = height;
    place(this.el, left, top, width, height);
    place(this.axisEl, left + width, top, axisWidth, height);
    for (const l of [this.bg, this.depth, this.main, this.overlay]) l?.resize(width, height, dpr);
    for (const l of [this.axisMain, this.axisOverlay]) l.resize(axisWidth, height, dpr);
    this.priceScale.height = height;
    const hidden = height <= 0;
    this.el.style.display = hidden ? 'none' : '';
    this.axisEl.style.display = hidden ? 'none' : '';
  }

  destroy(): void {
    this.el.remove();
    this.axisEl.remove();
  }
}

export function div(parent: HTMLElement, className: string): HTMLDivElement {
  const el = document.createElement('div');
  el.className = className;
  parent.appendChild(el);
  return el;
}

export function place(el: HTMLElement, left: number, top: number, width: number, height: number) {
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.width = `${Math.max(0, width)}px`;
  el.style.height = `${Math.max(0, height)}px`;
}
