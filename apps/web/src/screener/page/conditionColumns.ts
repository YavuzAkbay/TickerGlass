/** Fields you filter on become columns, without touching the user's own column choice. Pure. */

/** The table column that shows a server field (itself unless renamed). */
const SERVER_COLUMN: Record<string, string> = { chg1d: 'changePercent', cls: '', name: '' };

/** `columns` plus one per filtered field, before the trend column when there is one. */
export function withConditionColumns<C extends string>(
  columns: readonly C[],
  fields: readonly string[],
  shows: (column: string) => boolean,
  map: Record<string, string> = SERVER_COLUMN,
): C[] {
  const extra: C[] = [];
  for (const f of fields) {
    const c = (map[f] ?? f) as C;
    if (c && shows(c) && !columns.includes(c) && !extra.includes(c)) extra.push(c);
  }
  if (!extra.length) return columns as C[];
  const at = columns.indexOf('trend' as C);
  return at < 0
    ? [...columns, ...extra]
    : [...columns.slice(0, at), ...extra, ...columns.slice(at)];
}
