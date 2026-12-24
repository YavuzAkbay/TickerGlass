import type { StatsArea } from './api';

/** Lower case without accents, so `turkiye` finds `Türkiye`. */
const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** The areas whose name, code or other name contains `query`. */
export function filterAreas(areas: readonly StatsArea[], query: string): StatsArea[] {
  const q = fold(query.trim());
  if (!q) return [...areas];
  return areas.filter(
    (a) => a.code.toLowerCase() === q || [a.name, ...a.aliases].some((n) => fold(n).includes(q)),
  );
}

/** `1.4 MB`-style size of the stored values. */
export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 KB';
  const kb = bytes / 1024;
  return kb < 1024 ? `${Math.max(1, Math.round(kb))} KB` : `${(kb / 1024).toFixed(1)} MB`;
}

/** The ticked codes after switching `code`, in the server's order. */
export function withArea(areas: readonly StatsArea[], code: string, on: boolean): string[] {
  return areas.filter((a) => (a.code === code ? on : a.enabled)).map((a) => a.code);
}

/** The codes listed before "Show all": what is on, filled up to `count` in the server's order. */
export function firstAreas(areas: readonly StatsArea[], count = 8): string[] {
  const on = areas.filter((a) => a.enabled);
  const off = areas.filter((a) => !a.enabled).slice(0, Math.max(0, count - on.length));
  return [...on, ...off].map((a) => a.code);
}
