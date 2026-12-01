/** Expected-move band of the chosen option expiry: two price lines on the main pane (group `options`). */
import { isExpressionSymbol, PALETTE, type ChartPriceLine } from '@tickerglass/engine';
import { isNum } from '../sidebar/format';
import type { ChartSession } from '../chart/session';
import { useProviderStore } from '../api/provider';
import { fetchOptions, type OptionsResponse } from './api';
import { expectedMoveLabel } from './chain';
import { pickedExpiry, useOptionsPrefs } from './prefs';

export const OPTIONS_GROUP = 'options';
export const MOVE_COLOR = PALETTE.violet;

/** Upper and lower bound of the expected move; none when the chain has no expiry or a bound. */
export function buildMoveLines(data: OptionsResponse | null | undefined): ChartPriceLine[] {
  if (!data?.expiry) return [];
  const { upper, lower, expectedMovePct } = data.summary;
  if (!isNum(upper) || !isNum(lower)) return [];
  const label = isNum(expectedMovePct)
    ? expectedMoveLabel(expectedMovePct, data.expiry)
    : undefined;
  const base = {
    paneId: 'main',
    color: MOVE_COLOR,
    lineStyle: 'dashed',
    axisLabel: false,
  } as const;
  return [
    { ...base, id: 'move-upper', price: upper, ...(label ? { label } : {}) },
    { ...base, id: 'move-lower', price: lower, ...(label ? { label } : {}) },
  ];
}

/** Keep `chart`'s expected-move lines in sync with the switch, the symbol and the picked expiry. */
export function attachOptions(session: Pick<ChartSession, 'chart' | 'view'>): () => void {
  const { chart } = session;
  let token = 0;
  let disposed = false;

  const show = (lines: ChartPriceLine[]) => {
    if (!disposed) chart.setPriceLines(OPTIONS_GROUP, lines);
  };

  const load = () => {
    const mine = ++token;
    const { showMove, pick } = useOptionsPrefs.getState();
    const symbol = session.view.getState().symbol;
    show([]);
    if (!showMove || isExpressionSymbol(symbol)) return;
    if (!useProviderStore.getState().capabilities.options) return;
    fetchOptions(symbol, pickedExpiry(pick, symbol)).then(
      (data) => {
        if (mine === token) show(buildMoveLines(data));
      },
      () => {
        // No options for this symbol or the provider is down: the chart simply has no band
        // (the panel shows the error for the same request).
      },
    );
  };

  load();
  const offs = [
    useOptionsPrefs.subscribe((s, p) => {
      if (s.showMove !== p.showMove || s.pick !== p.pick) load();
    }),
    useProviderStore.subscribe((s, p) => {
      if (s.capabilities.options !== p.capabilities.options) load();
    }),
    session.view.subscribe((s, p) => {
      if (s.symbol !== p.symbol) load();
    }),
  ];
  return () => {
    disposed = true;
    token++;
    offs.forEach((off) => off());
    chart.setPriceLines(OPTIONS_GROUP, []);
  };
}
