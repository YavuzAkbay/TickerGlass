/**
 * Settings → Server → History archive: the rows shown and the delete flow, apart from the
 * component so they can be tested without a DOM.
 */
import { errorMessage } from '../api/client';
import { deleteArchive, type ArchiveSeries } from '../api/server';
import type { MessageKey, MessageParams } from '../i18n';
import { confirmDialog } from '../ui/Prompt';
import { toast } from '../ui/Toast';

export type Translate = (key: MessageKey, params?: MessageParams) => string;

/** What one delete button removes: a series with and without extended hours. */
export type ArchiveGroup = Omit<ArchiveSeries, 'prepost'>;

export function groupSeries(series: ArchiveSeries[]): ArchiveGroup[] {
  const groups = new Map<string, ArchiveGroup>();
  for (const { source, symbol, interval, bars, from, to } of series) {
    const key = JSON.stringify([source, symbol, interval]);
    const seen = groups.get(key);
    groups.set(
      key,
      seen
        ? {
            ...seen,
            bars: seen.bars + bars,
            from: Math.min(seen.from, from),
            to: Math.max(seen.to, to),
          }
        : { source, symbol, interval, bars, from, to },
    );
  }
  return [...groups.values()];
}

export const formatCount = (n: number): string => n.toLocaleString('en-US');

/** Ask, then delete one group, or (`group` null) all `rows` bars. False when cancelled. */
export async function deleteArchiveFlow(
  t: Translate,
  group: ArchiveGroup | null,
  rows: number,
): Promise<boolean> {
  const yes = await confirmDialog({
    title: t('arch.deleteTitle'),
    message: group
      ? t('arch.deleteText', {
          symbol: group.symbol,
          interval: group.interval,
          source: group.source,
        })
      : t('arch.deleteAllText', { rows: formatCount(rows) }),
    okLabel: t('arch.delete'),
    danger: true,
  });
  if (!yes) return false;
  try {
    const { deleted } = await deleteArchive(
      group ? { source: group.source, symbol: group.symbol, interval: group.interval } : {},
    );
    toast(t('arch.deleted', { count: formatCount(deleted) }), 'success');
  } catch (err) {
    toast(t('arch.deleteFail', { error: errorMessage(err) }), 'error', 6000);
  }
  // Also after a failure: a lost response may hide a finished delete.
  return true;
}
