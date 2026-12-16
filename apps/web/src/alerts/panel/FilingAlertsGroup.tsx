import { FileText, Trash2 } from 'lucide-react';
import { useEffect } from 'react';
import { errorMessage } from '../../api/client';
import type { FilingAlert } from '../../api/filings';
import { commands } from '../../commands/registry';
import { groupsText } from '../../symbolInfo/filingsModel';
import { confirmDialog } from '../../ui/Prompt';
import { toast } from '../../ui/Toast';
import {
  loadFilingAlerts,
  removeFilingAlert,
  startFilingAlertsFocusReload,
  updateFilingAlert,
  useFilingAlerts,
} from '../filingAlerts';

/** "SEC filings" block of the Alerts tab: the new-filing alerts (symbol, types, on/off, delete). */
export function FilingAlertsGroup() {
  const map = useFilingAlerts((s) => s.bySymbol);
  useEffect(() => {
    void loadFilingAlerts();
    return startFilingAlertsFocusReload();
  }, []);
  const list = Object.values(map).sort((a, b) => a.symbol.localeCompare(b.symbol));
  if (!list.length) return null;
  return (
    <section className="al-filings" data-testid="al-filings" aria-label="SEC filings alerts">
      <h3 className="al-filings-head">
        <FileText size={12} aria-hidden="true" /> SEC filings
      </h3>
      {list.map((a) => (
        <FilingAlertRow key={a.symbol} alert={a} />
      ))}
    </section>
  );
}

/** Exported for tests. */
export function FilingAlertRow({ alert }: { alert: FilingAlert }) {
  const toggle = (active: boolean) =>
    void updateFilingAlert(alert.symbol, { active }).catch((err) =>
      toast(`Filing alert not saved: ${errorMessage(err)}`, 'error', 6000),
    );
  const remove = () =>
    void confirmDialog({
      title: 'Delete filing alert',
      message: `Stop alerting on new ${alert.symbol} filings?`,
      okLabel: 'Delete',
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      removeFilingAlert(alert.symbol).catch((err) =>
        toast(`Filing alert not deleted: ${errorMessage(err)}`, 'error', 6000),
      );
    });
  return (
    <div
      className={`al-row al-fil-row${alert.active ? '' : ' al-paused'}`}
      data-testid="al-filing-row"
    >
      <input
        type="checkbox"
        className="al-fil-toggle"
        checked={alert.active}
        aria-label={`${alert.symbol} filing alert active`}
        onChange={(e) => toggle(e.target.checked)}
      />
      <div className="al-main">
        <button
          type="button"
          className="al-fil-symbol"
          onClick={() => commands.execute('chart.setSymbol', alert.symbol)}
        >
          {alert.symbol}
        </button>
        <div className="al-meta">{groupsText(alert.groups) || 'No filing types'}</div>
      </div>
      <button
        type="button"
        className="io-icon-btn al-more"
        aria-label={`Delete ${alert.symbol} filing alert`}
        onClick={remove}
      >
        <Trash2 size={15} />
      </button>
    </div>
  );
}
