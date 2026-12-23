/**
 * A table whose header sits outside the row scroller and follows it sideways. Both always have
 * a vertical scrollbar (`overflow-y: scroll`), so they share one scroll range.
 */

/** Copy `from`'s horizontal scroll to `to`. */
export function syncScroll(from: HTMLElement, to: HTMLElement | null): void {
  if (to && to.scrollLeft !== from.scrollLeft) to.scrollLeft = from.scrollLeft;
}

/** Smallest width of a grid row: track minimums, 8px column gaps, and `edges` (padding + border). */
export function minRowWidth(template: string, edges: number): number {
  const mins = [
    ...template.matchAll(/(?:minmax\((\d+(?:\.\d+)?)px[^)]*\)|(\d+(?:\.\d+)?)px)/g),
  ].map((m) => Number(m[1] ?? m[2]));
  return mins.reduce((a, b) => a + b, 0) + 8 * (mins.length - 1) + edges;
}
