/** "Money and costs": one row per setting, every field the same width. */
import type { StrategySettings } from '@tickerglass/backtest';
import type { ReactNode } from 'react';
import { useT } from '../i18n';
import { NumField } from './NumField';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="sx-row">
      <span>{label}</span>
      <span className="bt-field">{children}</span>
    </div>
  );
}

export function Money({
  settings,
  onChange,
}: {
  settings: StrategySettings;
  onChange: (s: StrategySettings) => void;
}) {
  const t = useT();
  const set = (patch: Partial<StrategySettings>) => onChange({ ...settings, ...patch });
  const { sizing, commission } = settings;
  return (
    <div className="bt-money">
      <Row label={t('stx.money.capital')}>
        <NumField
          label={t('stx.money.capital')}
          value={settings.initialCapital}
          min={1}
          onChange={(initialCapital) => set({ initialCapital })}
        />
      </Row>
      <Row label={t('stx.money.size')}>
        <NumField
          label={t('stx.money.size')}
          value={sizing.value}
          min={0}
          onChange={(value) => set({ sizing: { ...sizing, value } })}
        />
        <select
          className="io-input bt-select"
          aria-label={t('stx.money.sizeUnit')}
          value={sizing.mode}
          onChange={(e) =>
            set({
              sizing: { ...sizing, mode: e.target.value as StrategySettings['sizing']['mode'] },
            })
          }
        >
          <option value="percentEquity">{t('stx.money.percent')}</option>
          <option value="fixedQty">{t('stx.money.units')}</option>
          <option value="fixedCash">{t('stx.money.cash')}</option>
        </select>
      </Row>
      <label className="sx-row">
        <span>{t('stx.money.fractional')}</span>
        <input
          type="checkbox"
          role="switch"
          className="io-switch"
          checked={settings.fractional}
          onChange={(e) => set({ fractional: e.target.checked })}
        />
      </label>
      <Row label={t('stx.money.commission')}>
        <NumField
          label={t('stx.money.commission')}
          value={commission.value}
          min={0}
          onChange={(value) => set({ commission: { ...commission, value } })}
        />
        <select
          className="io-input bt-select"
          aria-label={t('stx.money.commissionUnit')}
          value={commission.mode}
          onChange={(e) =>
            set({
              commission: {
                ...commission,
                mode: e.target.value as StrategySettings['commission']['mode'],
              },
            })
          }
        >
          <option value="percent">{t('stx.money.percent')}</option>
          <option value="perOrder">{t('stx.money.perOrder')}</option>
          <option value="perShare">{t('stx.money.perUnit')}</option>
        </select>
      </Row>
      <Row label={t('stx.money.slippage')}>
        <NumField
          label={t('stx.money.slippage')}
          value={settings.slippagePct}
          min={0}
          max={50}
          onChange={(slippagePct) => set({ slippagePct })}
        />
      </Row>
      <Row label={t('stx.money.fill')}>
        <select
          className="io-input bt-select"
          aria-label={t('stx.money.fill')}
          value={settings.fillAt}
          onChange={(e) => set({ fillAt: e.target.value as StrategySettings['fillAt'] })}
        >
          <option value="nextOpen">{t('stx.money.nextOpen')}</option>
          <option value="close">{t('stx.money.close')}</option>
        </select>
      </Row>
      <Row label={t('stx.money.stop')}>
        <NumField
          label={t('stx.money.stop')}
          value={settings.stopLossPct}
          min={0}
          max={99}
          onChange={(stopLossPct) => set({ stopLossPct })}
        />
      </Row>
      <Row label={t('stx.money.target')}>
        <NumField
          label={t('stx.money.target')}
          value={settings.takeProfitPct}
          min={0}
          onChange={(takeProfitPct) => set({ takeProfitPct })}
        />
      </Row>
      <p className="sx-hint bt-note">{t('stx.money.note')}</p>
    </div>
  );
}
