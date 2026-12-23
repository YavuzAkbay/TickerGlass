/** Pure helpers and the sync action of the broker sync dialog (D5c). */
import { errorMessage } from '../api/client';
import { syncBroker, type BrokerCreate, type SyncResult } from '../api/brokers';
import { actionToast, dismissToast, toast } from '../ui/Toast';
import { reloadTransactions, undoImportBatch } from './store';

export interface AddForm {
  broker: 'alpaca' | 'ibkr';
  label: string;
  keyId: string;
  secretKey: string;
  paper: boolean;
  token: string;
  queryId: string;
}

export const EMPTY_ADD: AddForm = {
  broker: 'alpaca',
  label: '',
  keyId: '',
  secretKey: '',
  paper: false,
  token: '',
  queryId: '',
};

/** The form without its secrets (after a cancel or a failed connect). */
export const withoutSecrets = (f: AddForm): AddForm => ({ ...f, secretKey: '', token: '' });

export const BROKER_NAME = { alpaca: 'Alpaca', ibkr: 'IBKR Flex' } as const;

/** The create body, or the first problem with the form. */
export function buildCreate(f: AddForm): { body: BrokerCreate } | { error: string } {
  const label = f.label.trim() || BROKER_NAME[f.broker];
  if (f.broker === 'alpaca') {
    if (!f.keyId.trim() || !f.secretKey.trim())
      return { error: 'Enter the key id and secret key.' };
    return {
      body: {
        broker: 'alpaca',
        label,
        config: { paper: f.paper },
        credentials: { keyId: f.keyId.trim(), secretKey: f.secretKey.trim() },
      },
    };
  }
  if (!f.token.trim()) return { error: 'Enter the Flex token.' };
  if (!/^\d+$/.test(f.queryId.trim())) return { error: 'The query id is digits only.' };
  return {
    body: {
      broker: 'ibkr',
      label,
      config: { queryId: f.queryId.trim() },
      credentials: { token: f.token.trim() },
    },
  };
}

/** "short: 2, SPLIT: 1", or '' when nothing was unsupported. */
export function unsupportedText(u: Record<string, number>): string {
  return Object.entries(u)
    .filter(([, n]) => n > 0)
    .map(([reason, n]) => `${reason}: ${n}`)
    .join(', ');
}

const skippedTotal = (r: SyncResult) =>
  r.skipped + Object.values(r.unsupported).reduce((a, b) => a + b, 0);

/** "x added, y already there, z skipped" (z = rows the broker sent that cannot be imported). */
export function resultToast(r: SyncResult): string {
  const unsupported = skippedTotal(r) - r.skipped;
  return `${r.created} added, ${r.skipped} already there, ${unsupported} skipped`;
}

/** The dialog's one-line outcome. */
export function resultLine(r: SyncResult): string {
  const head = r.dryRun
    ? `Preview: ${r.created} would be added, ${r.skipped} already there`
    : `${r.created} added, ${r.skipped} already there`;
  const un = unsupportedText(r.unsupported);
  const more = r.truncated ? ' More history left, sync again.' : '';
  return `${head}${un ? `. Not imported: ${un}` : ''} (${r.fetched} fetched).${more}`;
}

/**
 * Sync (or preview) one connection. A real sync that created rows reloads the transactions and
 * offers Undo through a toast (`onUndone` runs after a successful undo). Returns the result; rejects with the server's `detail`.
 */
export async function runSync(
  portfolioId: string,
  connectionId: string,
  dryRun: boolean,
  onUndone?: () => void,
): Promise<SyncResult> {
  const r = await syncBroker(portfolioId, connectionId, dryRun);
  if (dryRun || r.created <= 0) return r;
  try {
    await reloadTransactions(portfolioId);
  } catch (e) {
    toast(`Synced, but reloading transactions failed: ${errorMessage(e)}`, 'error');
  }
  const batch = r.batch;
  if (batch) {
    const id = actionToast(
      resultToast(r),
      [
        {
          label: 'Undo',
          run: () => {
            dismissToast(id);
            undoImportBatch(portfolioId, batch)
              .then((n) => {
                toast(`Removed ${n} transaction${n === 1 ? '' : 's'}`, 'success');
                onUndone?.();
              })
              .catch((e: unknown) => toast(`Undo failed: ${errorMessage(e)}`, 'error'));
          },
        },
      ],
      'success',
      12000,
    );
  } else {
    toast(resultToast(r), 'success');
  }
  return r;
}
