/** New-filing alerts (`/filing-alerts`), one per symbol. The API is the source: loaded on demand. */
import { create } from 'zustand';
import {
  deleteFilingAlert,
  listFilingAlerts,
  patchFilingAlert,
  putFilingAlert,
  type FilingAlert,
  type FilingAlertIn,
} from '../api/filings';
import { ApiError, errorMessage } from '../api/client';
import { toast } from '../ui/Toast';

interface FilingAlertsState {
  /** Keyed by upper-case symbol. */
  bySymbol: Record<string, FilingAlert>;
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
}

export const useFilingAlerts = create<FilingAlertsState>()(() => ({
  bySymbol: {},
  status: 'idle',
  error: null,
}));

export const filingAlertKey = (symbol: string): string => symbol.trim().toUpperCase();

let loading: Promise<void> | null = null;

/** (Re)load the list; concurrent calls share one request. */
export function loadFilingAlerts(): Promise<void> {
  lastLoad = Date.now();
  loading ??= (async () => {
    if (useFilingAlerts.getState().status !== 'ready')
      useFilingAlerts.setState({ status: 'loading' });
    try {
      const list = await listFilingAlerts();
      useFilingAlerts.setState({
        bySymbol: Object.fromEntries(list.map((a) => [filingAlertKey(a.symbol), a])),
        status: 'ready',
        error: null,
      });
    } catch (err) {
      useFilingAlerts.setState({ status: 'error', error: errorMessage(err) });
    }
  })().finally(() => (loading = null));
  return loading;
}

const FOCUS_RELOAD_MS = 30_000;
let lastLoad = 0;

/** Reload on window focus, at most every 30 s. Returns the stop function. */
export function startFilingAlertsFocusReload(): () => void {
  const on = () => {
    if (useFilingAlerts.getState().status === 'idle') return;
    if (Date.now() - lastLoad < FOCUS_RELOAD_MS) return;
    void loadFilingAlerts();
  };
  window.addEventListener('focus', on);
  return () => window.removeEventListener('focus', on);
}

/** Create (PUT). rejects with the API error (the caller reports it). */
export async function saveFilingAlert(symbol: string, body: FilingAlertIn): Promise<FilingAlert> {
  const saved = await putFilingAlert(symbol, body);
  useFilingAlerts.setState((s) => ({
    bySymbol: { ...s.bySymbol, [filingAlertKey(symbol)]: saved },
  }));
  return saved;
}

/** Edit an existing alert (PATCH). A 404 drops it from the store, says so and resolves null. */
export async function updateFilingAlert(
  symbol: string,
  patch: Partial<FilingAlertIn>,
): Promise<FilingAlert | null> {
  try {
    const saved = await patchFilingAlert(symbol, patch);
    useFilingAlerts.setState((s) => ({
      bySymbol: { ...s.bySymbol, [filingAlertKey(symbol)]: saved },
    }));
    return saved;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      useFilingAlerts.setState((s) => {
        const next = { ...s.bySymbol };
        delete next[filingAlertKey(symbol)];
        return { bySymbol: next };
      });
      toast('Filing alert was removed elsewhere', 'info');
      return null;
    }
    throw err;
  }
}

export async function removeFilingAlert(symbol: string): Promise<void> {
  await deleteFilingAlert(symbol);
  useFilingAlerts.setState((s) => {
    const next = { ...s.bySymbol };
    delete next[filingAlertKey(symbol)];
    return { bySymbol: next };
  });
}

/** Test hook. */
export function resetFilingAlerts(): void {
  loading = null;
  useFilingAlerts.setState({ bySymbol: {}, status: 'idle', error: null });
}
