import { Bell, LoaderCircle } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { errorMessage } from '../api/client';
import type { FilingAlertIn } from '../api/filings';
import { useUiStore } from '../store/ui';
import { NotifyPicker } from '../alerts/NotifyPicker';
import {
  filingAlertKey,
  loadFilingAlerts,
  removeFilingAlert,
  saveFilingAlert,
  startFilingAlertsFocusReload,
  updateFilingAlert,
  useFilingAlerts,
} from '../alerts/filingAlerts';
import { useAlerts } from '../alerts/store';
import { useT } from '../i18n';
import { Popover } from '../ui/Popover';
import { Reveal } from '../ui/Reveal';
import { toast } from '../ui/Toast';
import {
  ALERT_GROUPS,
  alertDraft,
  canSaveAlert,
  groupLabel,
  toggleGroup,
  type AlertDraft,
} from './filingsModel';

/** Bell in the section header: a popover to create, change or remove this symbol's filing alert. */
export function FilingAlertBell({ symbol }: { symbol: string }) {
  const t = useT();
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const existing = useFilingAlerts((s) => s.bySymbol[filingAlertKey(symbol)]);

  useEffect(() => {
    void loadFilingAlerts();
    return startFilingAlertsFocusReload();
  }, []);
  const toggle = () => {
    if (!open) void loadFilingAlerts();
    setOpen((v) => !v);
  };
  const close = () => {
    setOpen(false);
    btn?.focus();
  };

  const label = existing
    ? t(existing.active ? 'si.filingAlertOn' : 'si.filingAlertPaused', { symbol })
    : t('si.filingAlert', { symbol });
  return (
    <>
      <button
        ref={setBtn}
        type="button"
        className={`si-fa-bell${existing?.active ? ' on' : ''}`}
        data-testid="si-filings-bell"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
      >
        <Bell size={13} aria-hidden="true" fill={existing?.active ? 'currentColor' : 'none'} />
      </button>
      <Popover
        anchor={btn}
        open={open}
        onClose={close}
        placement="bottom-end"
        className="si-fa-pop"
        ignore={[btn]}
      >
        <FilingAlertForm symbol={symbol} initial={existing ?? null} onDone={close} />
      </Popover>
    </>
  );
}

/** Exported for tests: the popover content. */
export function FilingAlertForm({
  symbol,
  initial,
  onDone,
}: {
  symbol: string;
  initial: Parameters<typeof alertDraft>[0];
  onDone: () => void;
}) {
  const t = useT();
  const channels = useAlerts((s) => s.channels);
  const [draft, setDraft] = useState<AlertDraft>(() => alertDraft(initial));
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const spinner = <LoaderCircle size={13} className="io-spin" aria-hidden="true" />;
  const ok = canSaveAlert(draft);
  const rootRef = useRef<HTMLDivElement>(null);
  const idPrefix = `fa-${useId()}`;
  useEffect(() => {
    rootRef.current?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus();
  }, []);

  const save = async () => {
    if (!ok) return;
    setBusy('save');
    const body: FilingAlertIn = {
      groups: draft.groups,
      notify: draft.notify,
      active: draft.active,
    };
    try {
      if (initial) {
        const saved = await updateFilingAlert(symbol, body);
        if (saved) toast(t('si.filingAlertSaved'), 'success');
      } else {
        await saveFilingAlert(symbol, body);
        toast(t('si.filingAlertSaved'), 'success');
      }
      onDone();
    } catch (err) {
      toast(`${t('si.filingAlertFailed')}: ${errorMessage(err)}`, 'error', 6000);
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    setBusy('remove');
    try {
      await removeFilingAlert(symbol);
      toast(t('si.filingAlertRemoved'), 'success');
      onDone();
    } catch (err) {
      toast(`${t('si.filingAlertFailed')}: ${errorMessage(err)}`, 'error', 6000);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      ref={rootRef}
      className="si-fa"
      role="dialog"
      aria-label={t('si.filingAlertTitle')}
      data-testid="si-filings-popover"
    >
      <div className="si-fa-title">
        {t('si.filingAlertTitle')} · <span className="rs-num">{symbol}</span>
      </div>
      <fieldset className="si-fa-groups">
        <legend>{t('si.filingAlertGroupsLabel')}</legend>
        {ALERT_GROUPS.map((g) => (
          <label key={g} className="dlg-check">
            <input
              type="checkbox"
              checked={draft.groups.includes(g)}
              onChange={() => setDraft((d) => ({ ...d, groups: toggleGroup(d.groups, g) }))}
            />
            <span>{groupLabel(g)}</span>
          </label>
        ))}
      </fieldset>
      {initial ? (
        <label className="dlg-check">
          <input
            type="checkbox"
            checked={draft.active}
            onChange={(e) => setDraft((d) => ({ ...d, active: e.target.checked }))}
          />
          <span>{t('si.filingAlertActive')}</span>
        </label>
      ) : null}
      <div className="si-fa-notify">
        <NotifyPicker
          notify={draft.notify}
          onChange={(notify) => setDraft((d) => ({ ...d, notify }))}
          channels={channels}
          compact
          onManage={() => {
            onDone();
            useUiStore.getState().openDialog('settings', { tab: 'channels' });
          }}
          idPrefix={idPrefix}
        />
      </div>
      <Reveal open={!ok}>
        <div className="si-fa-hint">{t('si.filingAlertNeedGroup')}</div>
      </Reveal>
      <div className="si-fa-actions">
        {initial ? (
          <button
            type="button"
            className="io-btn"
            disabled={busy !== null}
            data-testid="si-filings-remove"
            onClick={() => void remove()}
          >
            {busy === 'remove' ? spinner : null}
            {t('si.filingAlertRemove')}
          </button>
        ) : null}
        <button
          type="button"
          className="io-btn io-btn-primary"
          disabled={busy !== null || !ok}
          data-testid="si-filings-save"
          onClick={() => void save()}
        >
          {busy === 'save' ? spinner : null}
          {t(initial ? 'si.filingAlertSave' : 'si.filingAlertCreate')}
        </button>
      </div>
    </div>
  );
}
