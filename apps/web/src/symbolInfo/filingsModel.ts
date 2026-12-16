/** Pure helpers of the SEC filings section (groups, 8-K item labels, new-filing alert form). */
import { DEFAULT_NOTIFY, type AlertNotify } from '@tickerglass/alerts';
import type { Filing, FilingAlert } from '../api/filings';

/** Chip groups, in display order (`all` is the unfiltered view). */
export const FILING_CHIPS = [
  'all',
  'periodic',
  'current',
  'ownership',
  'proxy',
  'offering',
] as const;
export type FilingChip = (typeof FILING_CHIPS)[number];

/** Groups a new-filing alert can watch. */
export const ALERT_GROUPS = ['periodic', 'current', 'ownership', 'proxy', 'offering'] as const;

/** A new alert starts on the filings most people want: 10-K / 10-Q and 8-K. */
export const DEFAULT_ALERT_GROUPS: readonly string[] = ['periodic', 'current'];

const GROUP_LABELS: Record<string, string> = {
  all: 'All',
  periodic: 'Periodic',
  current: 'Current',
  ownership: 'Ownership',
  proxy: 'Proxy',
  offering: 'Offering',
  other: 'Other',
};

export const groupLabel = (g: string): string => GROUP_LABELS[g] ?? g;

/** Current 8-K items (SEC Form 8-K general instructions, sections 1 to 9). */
const ITEM_LABELS: Record<string, string> = {
  '1.01': 'Material agreement',
  '1.02': 'Agreement terminated',
  '1.03': 'Bankruptcy or receivership',
  '1.04': 'Mine safety',
  '1.05': 'Cybersecurity incident',
  '2.01': 'Acquisition or disposition',
  '2.02': 'Results of operations',
  '2.03': 'Direct financial obligation',
  '2.04': 'Obligation accelerated',
  '2.05': 'Exit or disposal costs',
  '2.06': 'Material impairments',
  '3.01': 'Delisting or listing transfer',
  '3.02': 'Unregistered equity sales',
  '3.03': 'Change in holder rights',
  '4.01': 'Auditor change',
  '4.02': 'Financials not reliable',
  '5.01': 'Change in control',
  '5.02': 'Officer or director change',
  '5.03': 'Bylaws or fiscal year change',
  '5.04': 'Benefit plan blackout',
  '5.05': 'Ethics code change',
  '5.06': 'Change in shell status',
  '5.07': 'Shareholder vote',
  '5.08': 'Director nominations',
  '6.01': 'ABS informational material',
  '6.02': 'Servicer or trustee change',
  '6.03': 'Credit enhancement change',
  '6.04': 'Failure to make a distribution',
  '6.05': 'Securities Act updates',
  '6.06': 'Static pool',
  '6.10': 'Alternative filings',
  '7.01': 'Reg FD disclosure',
  '8.01': 'Other events',
  '9.01': 'Financial statements and exhibits',
};

/** "Results of operations" for `2.02`; the bare number for one this map does not know. */
export const itemLabel = (item: string): string => ITEM_LABELS[item.trim()] ?? item.trim();

/** Item numbers from an array or a comma-separated string ("2.02,9.01"); blanks dropped. */
export function itemList(items: readonly string[] | string | null | undefined): string[] {
  const raw = typeof items === 'string' ? items.split(',') : (items ?? []);
  return raw.map((i) => String(i).trim()).filter(Boolean);
}

/** Labels of the items worth showing: the exhibits item (9.01) goes last and only when alone. */
export function itemLabels(items: readonly string[] | string | null | undefined): string[] {
  const list = itemList(items);
  const main = list.filter((i) => i !== '9.01');
  return (main.length ? main : list).map(itemLabel);
}

/** What a row says about the filing: its 8-K item labels, else the form description. */
export function filingSummary(f: Pick<Filing, 'items' | 'description'>): string {
  const labels = itemLabels(f.items);
  return labels.length ? labels.join(' · ') : (f.description ?? '');
}

/** Filings of one chip group (`all` keeps everything). Input order (newest first) is kept. */
export function filterFilings(filings: readonly Filing[], chip: FilingChip): Filing[] {
  return chip === 'all' ? [...filings] : filings.filter((f) => f.group === chip);
}

/** Chips that have at least one filing (plus `all`), in display order. */
export function availableChips(filings: readonly Filing[]): FilingChip[] {
  const have = new Set(filings.map((f) => f.group));
  return FILING_CHIPS.filter((c) => c === 'all' || have.has(c));
}

/** `https` URLs only: anything else from the server is not linked. */
export const safeUrl = (u: string | null | undefined): string | null =>
  typeof u === 'string' && /^https:\/\//i.test(u) ? u : null;

// ------------------------------------------------------------------ alert form

export interface AlertDraft {
  groups: string[];
  notify: AlertNotify;
  active: boolean;
}

/** The form's starting point: the saved alert, else the defaults. */
export function alertDraft(existing: FilingAlert | null | undefined): AlertDraft {
  if (!existing)
    return { groups: [...DEFAULT_ALERT_GROUPS], notify: { ...DEFAULT_NOTIFY }, active: true };
  return {
    groups: sortGroups(existing.groups ?? []),
    notify: { ...DEFAULT_NOTIFY, ...existing.notify },
    active: existing.active !== false,
  };
}

/** Known groups first in display order, unknown ones after; no duplicates. */
export function sortGroups(groups: readonly string[]): string[] {
  const set = new Set(groups);
  const known: string[] = ALERT_GROUPS.filter((g) => set.has(g));
  return [...known, ...[...set].filter((g) => !known.includes(g))];
}

export function toggleGroup(groups: readonly string[], group: string): string[] {
  return sortGroups(
    groups.includes(group) ? groups.filter((g) => g !== group) : [...groups, group],
  );
}

/** An alert needs a group to watch. */
export const canSaveAlert = (d: Pick<AlertDraft, 'groups'>): boolean => d.groups.length > 0;

/** "Periodic, Current" */
export const groupsText = (groups: readonly string[]): string =>
  sortGroups(groups).map(groupLabel).join(', ');

// ------------------------------------------------------------------ alert log

export interface FilingLogInfo {
  form: string;
  group: string | null;
  accession: string | null;
  url: string | null;
  items: string[];
}

/**
 * The filing behind a log entry (`kind: "filing"`, values `{form, group, accession, url, items}`),
 * or null for any other entry. Tolerant: the kind may be missing from the payload, in which case
 * `values.form` plus `values.accession` identify it.
 */
export function filingLogInfo(entry: { kind?: unknown; values?: unknown }): FilingLogInfo | null {
  const v = entry.values;
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const form = typeof o.form === 'string' ? o.form : null;
  const isFiling = entry.kind === 'filing' || (form !== null && typeof o.accession === 'string');
  if (!isFiling || !form) return null;
  return {
    form,
    group: typeof o.group === 'string' ? o.group : null,
    accession: typeof o.accession === 'string' ? o.accession : null,
    url: safeUrl(typeof o.url === 'string' ? o.url : null),
    items: itemList(
      Array.isArray(o.items) || typeof o.items === 'string' ? (o.items as string[]) : null,
    ),
  };
}
