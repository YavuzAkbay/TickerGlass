import { TableProperties } from 'lucide-react';
import { useMemo } from 'react';
import { isCompareId } from '../../compare/model';
import { useChartView } from '../../store/chartView';
import { useChartStore } from '../../store/chart';
import { PanelEmpty } from '../../ui/PanelEmpty';
import {
  changeClassPair,
  priceDecimals,
  fmtAuto,
  fmtCompact,
  fmtPrice,
  fmtSigned,
  isNum,
  makeDateFormatter,
  resolveTimezone,
} from '../format';
import { useChartTick } from '../hooks';

function Row({ label, value, cls }: { label: string; value: string; cls?: string }) {
  return (
    <div className="rs-kv">
      <span className="rs-kv-label">{label}</span>
      <span className={`rs-kv-value rs-num ${cls ?? ''}`}>{value}</span>
    </div>
  );
}

const valueText = (values: readonly number[]): string =>
  values.length ? values.map((v) => fmtAuto(v)).join('  ') : '—';

/** Values under the crosshair (or for the last bar). */
export function DataWindow() {
  const chart = useChartStore((s) => s.chart);
  const symbolInfo = useChartStore((s) => s.symbolInfo);
  const crosshair = useChartStore((s) => s.crosshair);
  const tzSetting = useChartView((s) => s.timezone);
  const interval = useChartView((s) => s.interval);
  useChartTick(chart, ['dataLoaded', 'stateChange', 'barUpdate']);

  const intraday = !/[DWM]$/.test(interval);
  const tz = resolveTimezone(tzSetting, symbolInfo?.timezone);
  const dateFmt = useMemo(() => makeDateFormatter(tz, intraday), [tz, intraday]);

  if (!chart)
    return (
      <PanelEmpty icon={TableProperties} title="No chart" text="Values show once a chart loads." />
    );

  const store = chart.store;
  const index = crosshair?.bar && isNum(crosshair.index) ? crosshair.index : store.length - 1;
  const bar = store.bar(index);
  const prev = store.bar(index - 1);
  const d = priceDecimals(symbolInfo, bar?.close);
  const change = bar && prev ? bar.close - prev.close : null;
  const changePct = change !== null && prev && prev.close ? (change / prev.close) * 100 : null;
  const cls = changeClassPair(change, d, changePct);
  const compares = chart.panes.flatMap((p) => p.series.filter((s) => isCompareId(s.id)));

  return (
    <div className="rs-datawin">
      <div className="rs-dw-head">
        <span className="rs-dw-symbol">{symbolInfo?.symbol ?? chart.getSymbol()}</span>
        <span className="rs-dw-chip">{interval}</span>
        <span
          className={`rs-dw-chip rs-dw-live${crosshair?.bar ? ' on' : ''}`}
          title={crosshair?.bar ? 'Bar under the crosshair' : 'Last bar'}
        >
          {crosshair?.bar ? 'Crosshair' : 'Last bar'}
        </span>
      </div>
      <div className="rs-dw-card">
        <Row label="Date" value={bar ? dateFmt.format(new Date(bar.time * 1000)) : '—'} />
        <Row label="Open" value={fmtPrice(bar?.open, d)} />
        <Row label="High" value={fmtPrice(bar?.high, d)} />
        <Row label="Low" value={fmtPrice(bar?.low, d)} />
        <Row label="Close" value={fmtPrice(bar?.close, d)} cls={cls} />
        <Row label="Change" value={fmtSigned(change, d)} cls={cls} />
        <Row label="Change %" value={fmtSigned(changePct, 2, '%')} cls={cls} />
        <Row label="Volume" value={fmtCompact(bar?.volume)} />
      </div>
      {bar && compares.length > 0 ? (
        <div className="rs-dw-card">
          <div className="rs-section-title">Compare</div>
          {compares.map((s) => (
            <Row key={s.id} label={s.title || s.id} value={valueText(s.valuesAt(index))} />
          ))}
        </div>
      ) : null}
      {chart.panes.map((pane) => {
        const series = pane.series.filter((s) => s.id !== 'main' && !isCompareId(s.id));
        if (!series.length || !bar) return null;
        return (
          <div key={pane.id} className="rs-dw-card">
            <div className="rs-section-title">
              {pane.id === 'main' ? 'Overlays' : series[0]?.title || pane.id}
            </div>
            {series.map((s) => {
              const values = s.valuesAt(index);
              return <Row key={s.id} label={s.title || s.id} value={valueText(values)} />;
            })}
          </div>
        );
      })}
    </div>
  );
}
