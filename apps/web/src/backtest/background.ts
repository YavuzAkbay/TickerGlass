/**
 * Indicators a strategy reads that need more than the chart's bars (another timeframe, financial
 * statements, a second symbol, a user script), computed without drawing them. The chart's own
 * controller does the work against a stand-in for the chart that keeps values instead of studies.
 */
import type { Chart, StudyApi, StudyData, StudyDataPatch, StudySpec } from '@tickerglass/engine';
import type { ChartSession } from '../chart/session';
import { feed } from '../chart/feed';
import { controllerFor } from '../indicators/attach';
import type { ChartHost } from '../indicators/controller';
import type { IndicatorState } from '../indicators/model';
import { createIndicatorRuntimeStore } from '../indicators/store';
import { useScriptsStore } from '../scripts/store';
import { stableJson } from './stableJson';
import { idOf, wantedInstances, type Wanted } from './wanted';

interface Kept {
  spec: StudySpec;
  data: StudyData | null;
}

/** The chart as the controller sees it: real bars and symbol, studies kept in memory only. */
export class HiddenStudies implements ChartHost {
  private readonly kept = new Map<string, Kept>();

  constructor(
    private readonly chart: Chart,
    /** A study got a full set of values (not every live tick). */
    private readonly onData: () => void,
  ) {}

  get store() {
    return this.chart.store;
  }
  get symbolInfo() {
    return this.chart.symbolInfo;
  }
  get seriesRevision() {
    return this.chart.seriesRevision;
  }
  getSymbol = () => this.chart.getSymbol();
  getInterval = () => this.chart.getInterval();
  /** Panes and studies of the real chart are not ours: only its bars are followed. */
  on: ChartHost['on'] = (event, fn) =>
    event === 'paneRemoved' || event === 'studiesCleared' ? () => {} : this.chart.on(event, fn);

  addStudy(spec: StudySpec): string {
    this.kept.set(spec.id, { spec, data: null });
    return 'main';
  }
  removeStudy(id: string): void {
    this.kept.delete(id);
  }
  moveStudy(): string {
    return 'main';
  }
  getStudies(): ReturnType<StudyApi['getStudies']> {
    return [...this.kept.values()].map(({ spec }) => ({
      id: spec.id,
      paneId: 'main',
      title: spec.title,
      visible: false,
    }));
  }
  setStudyData(id: string, data: StudyData): void {
    const study = this.kept.get(id);
    if (!study || data.revision !== this.seriesRevision) return;
    study.data = data;
    this.onData();
  }
  updateStudyData(id: string, patch: StudyDataPatch): void {
    const data = this.kept.get(id)?.data;
    if (!data || patch.revision !== data.revision || patch.from > data.length) return;
    for (const [out, tail] of Object.entries(patch.values)) {
      let values = data.values[out];
      if (!values || values.length < patch.length) {
        const grown = new Float64Array(patch.length + 256).fill(NaN);
        if (values) grown.set(values.subarray(0, data.length));
        data.values[out] = values = grown;
      }
      values.set(tail.subarray(0, patch.length - patch.from), patch.from);
    }
    data.length = patch.length;
  }
  setStudyVisible(): void {}
  updateStudySpec(): void {}
  setStudyStyle(): void {}
  getStudyValues(): ReturnType<StudyApi['getStudyValues']> {
    return [];
  }
  getLegendSlot(): null {
    return null;
  }

  /** One output on the bars shown now, or null while there is none. */
  values(id: string, outputId: string): Float64Array | null {
    const data = this.kept.get(id)?.data;
    if (!data || data.revision !== this.seriesRevision) return null;
    return data.values[outputId]?.subarray(0, data.length) ?? null;
  }
}

export type Reading = { values: ArrayLike<number> } | { loading: true } | { problem: string };

export interface Background {
  want: (ops: readonly Wanted[], onChart: readonly IndicatorState[]) => void;
  read: (op: Wanted & { outputId: string }) => Reading;
  destroy: () => void;
}

/** `onChange`: values arrived or an indicator failed. */
export function createBackground(session: ChartSession, onChange: () => void): Background {
  const runtime = createIndicatorRuntimeStore();
  let lastError = '';
  const host = new HiddenStudies(session.chart, () => {
    lastError = '';
    onChange();
  });
  const { controller, port } = controllerFor(session, feed, {
    chart: host,
    runtime,
    // Shown next to the rule instead of as a toast.
    onError: (message) => {
      lastError = message;
      onChange();
    },
  });
  let list: IndicatorState[] = [];
  let failed = '';
  const offs = [
    runtime.subscribe((s) => {
      const now = stableJson(Object.entries(s.status).filter(([, v]) => v.state === 'error'));
      if (now === failed) return;
      failed = now;
      onChange();
    }),
    useScriptsStore.subscribe((s, prev) => {
      if (s.scripts === prev.scripts) return;
      // The chart's own subscription has registered the new definitions by the next task.
      setTimeout(() => {
        if (!offs.length) return;
        controller.sync(list);
        for (const script of s.scripts)
          if (!prev.scripts.includes(script)) port.reloadScript(script.id);
      });
    }),
  ];
  return {
    want(ops, onChart) {
      list = wantedInstances(ops, onChart);
      controller.sync(list);
    },
    read(op) {
      const id = idOf(op);
      const status = runtime.getState().status[id];
      if (status?.state === 'error') return { problem: status.message };
      const values = host.values(id, op.outputId);
      if (values) return { values };
      return status?.state === 'waiting' && lastError ? { problem: lastError } : { loading: true };
    },
    destroy() {
      offs.splice(0).forEach((off) => off());
      controller.destroy();
    },
  };
}
