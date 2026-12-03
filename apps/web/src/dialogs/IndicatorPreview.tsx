import { intervalSeconds, parseInterval } from '@tickerglass/engine';
import type {
  AnyIndicatorDefinition,
  BarArrays,
  InputValueMap,
  OutputStyleOverrides,
  RuntimeContext,
} from '@tickerglass/indicators';
import { useId, useMemo, useState } from 'react';
import {
  PREVIEW_HEIGHT,
  PREVIEW_HISTORY,
  PREVIEW_WIDTH,
  buildPreview,
  type Mark,
  type PreviewModel,
} from '../indicators/preview';
import { useChartStore } from '../store/chart';

export interface ChartSample {
  label: string;
  interval: string;
  bars: BarArrays;
  context: RuntimeContext;
}

function secondsOf(interval: string): number {
  try {
    return intervalSeconds(parseInterval(interval));
  } catch {
    return 0;
  }
}

/** The active chart's latest bars, copied once so live ticks do not redraw the preview. */
function sampleActiveChart(): ChartSample | null {
  const chart = useChartStore.getState().chart;
  if (!chart || chart.store.length < 2) return null;
  const { store } = chart;
  const n = store.length;
  const from = Math.max(0, n - PREVIEW_HISTORY);
  const info = chart.symbolInfo;
  const interval = chart.getInterval();
  return {
    label: `${chart.getSymbol()} ${interval}`,
    interval,
    bars: {
      time: store.time.slice(from, n),
      open: store.open.slice(from, n),
      high: store.high.slice(from, n),
      low: store.low.slice(from, n),
      close: store.close.slice(from, n),
      volume: store.volume.slice(from, n),
    },
    context: {
      timezone: info?.timezone ?? 'UTC',
      session: info?.session ?? null,
      intervalSeconds: secondsOf(interval),
    },
  };
}

export const useChartSample = (): ChartSample | null => useState(sampleActiveChart)[0];

interface Props {
  def: AnyIndicatorDefinition;
  inputs: InputValueMap;
  styles: OutputStyleOverrides;
  sample: ChartSample | null;
}

/** What the highlighted indicator looks like on the chart's own recent bars. */
export function IndicatorPreview({ def, inputs, styles, sample }: Props) {
  const result = useMemo(
    () =>
      sample
        ? buildPreview({ def, inputs, styles, ...sample })
        : { unavailable: 'The chart has no bars to preview on yet.' },
    [def, inputs, styles, sample],
  );
  return (
    <figure className="indp-preview">
      {'model' in result ? (
        <>
          <Drawing model={result.model} label={`${def.name} on ${sample?.label ?? 'the chart'}`} />
          <figcaption>Preview on {sample?.label}</figcaption>
        </>
      ) : (
        <p className="indp-preview-none">{result.unavailable}</p>
      )}
    </figure>
  );
}

function Drawing({ model, label }: { model: PreviewModel; label: string }) {
  const clip = useId();
  const { candles, candleWidth, divider, marks } = model;
  return (
    <svg viewBox={`0 0 ${PREVIEW_WIDTH} ${PREVIEW_HEIGHT}`} role="img" aria-label={label}>
      <clipPath id={clip}>
        <rect x={0} y={model.clip.y} width={PREVIEW_WIDTH} height={model.clip.height} />
      </clipPath>
      <g className="indp-candles">
        {candles.map((c) => (
          <g key={c.x} className={c.up ? 'up' : 'down'}>
            <line x1={c.x} x2={c.x} y1={c.high} y2={c.low} />
            <rect x={c.x - candleWidth / 2} y={c.top} width={candleWidth} height={c.height} />
          </g>
        ))}
      </g>
      {divider === null ? null : (
        <line className="indp-divider" x1={0} x2={PREVIEW_WIDTH} y1={divider} y2={divider} />
      )}
      <g clipPath={`url(#${clip})`}>
        {marks.map((m, i) => (
          <Shape key={i} mark={m} />
        ))}
      </g>
    </svg>
  );
}

function Shape({ mark: m }: { mark: Mark }) {
  if (m.type === 'rect')
    return <rect x={m.x} y={m.y} width={m.width} height={m.height} fill={m.color} />;
  if (m.type === 'dot') return <circle cx={m.x} cy={m.y} r={m.r} fill={m.color} />;
  if (m.type === 'area') return <path d={m.d} fill={m.color} />;
  return (
    <path
      d={m.d}
      fill="none"
      stroke={m.color}
      strokeWidth={m.width}
      strokeDasharray={m.dash}
      strokeOpacity={m.opacity}
      strokeLinejoin="round"
      strokeLinecap="round"
    />
  );
}
