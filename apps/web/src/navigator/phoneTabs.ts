/** Sections that lead the phone tab bar; the rest follow in rail order. */
const FIRST = ['watchlist', 'alerts', 'portfolio', 'ai'];
/** Width one tab needs, and the rail's own padding, in px (navigator.css). */
const TAB = 44;
const PAD = 8;

/**
 * Phone tab bar order and how many entries fit into `width`; when not all do, one slot is
 * left for "More". An unmeasured width (0) shows everything.
 */
export function phoneTabs<T extends string>(
  ids: readonly T[],
  width: number,
): { order: T[]; shown: number } {
  const first = FIRST.flatMap((f) => ids.filter((id) => id === f));
  const order = [...first, ...ids.filter((id) => !FIRST.includes(id))];
  const slots = Math.floor((width - PAD) / TAB);
  const shown = width <= 0 || order.length <= slots ? order.length : Math.max(0, slots - 1);
  return { order, shown };
}
