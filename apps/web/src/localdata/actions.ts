/**
 * What the "Imported data" block does when asked: preview, import, delete. Plain async
 * functions (the component only holds state), so the flows can be tested without a DOM.
 */
import { ApiError, errorMessage } from '../api/client';
import type { MessageKey, MessageParams } from '../i18n';
import { confirmDialog } from '../ui/Prompt';
import { toast } from '../ui/Toast';
import {
  deleteLocalSymbol,
  importBars,
  unmappedHeaders,
  type ImportParams,
  type ImportReport,
  type LocalSymbol,
} from './api';
import { refreshLocalSymbol } from './refresh';

export type Translate = (key: MessageKey, params?: MessageParams) => string;

export type ImportOutcome =
  | { kind: 'ok'; report: ImportReport }
  /** The server could not map the file: offer the column and date order pickers. */
  | { kind: 'mapping'; message: string; headers: string[] }
  | { kind: 'error'; message: string };

const hasDetail = (body: unknown): boolean =>
  typeof (body as { detail?: unknown } | null | undefined)?.detail === 'string';

function failure(t: Translate, err: unknown): ImportOutcome {
  const headers = unmappedHeaders(err);
  if (headers) return { kind: 'mapping', message: errorMessage(err), headers };
  // The API names the limit it hit; a reverse proxy's own 413 has no useful body.
  if (err instanceof ApiError && err.status === 413 && !hasDetail(err.body))
    return { kind: 'error', message: t('local.error.tooLargeServer') };
  return { kind: 'error', message: errorMessage(err) };
}

/** Dry run: what the import would do. */
export async function previewFlow(
  t: Translate,
  symbol: string,
  file: Blob,
  params: ImportParams,
): Promise<ImportOutcome> {
  try {
    return { kind: 'ok', report: await importBars(symbol, file, params, true) };
  } catch (err) {
    return failure(t, err);
  }
}

export async function importFlow(
  t: Translate,
  symbol: string,
  file: Blob,
  params: ImportParams,
): Promise<ImportOutcome> {
  let report: ImportReport;
  try {
    report = await importBars(symbol, file, params, false);
  } catch (err) {
    // A lost response may hide a finished import: never keep what was cached before it.
    if (err instanceof ApiError && err.status === 0) await refreshLocalSymbol(symbol);
    return failure(t, err);
  }
  await refreshLocalSymbol(symbol);
  toast(t('local.imported', { bars: report.bars, symbol }), 'success');
  return { kind: 'ok', report };
}

/** Ask, then delete. True when the symbol was deleted. */
export async function deleteFlow(t: Translate, item: LocalSymbol): Promise<boolean> {
  const { symbol } = item;
  const yes = await confirmDialog({
    title: t('local.deleteTitle'),
    message: t('local.deleteText', { symbol }),
    okLabel: t('local.delete'),
    danger: true,
  });
  if (!yes) return false;
  try {
    await deleteLocalSymbol(symbol);
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) await refreshLocalSymbol(symbol);
    toast(t('local.deleteFail', { symbol, error: errorMessage(err) }), 'error', 6000);
    return false;
  }
  await refreshLocalSymbol(symbol);
  toast(t('local.deleted', { symbol }), 'success');
  return true;
}
