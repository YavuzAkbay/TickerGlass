import type { DataFeed } from '@tickerglass/engine';
import { replayFeed } from '../chart/feed';
import { fetchFlowBars } from '../orderflow/api';
import { getFlowStream } from '../orderflow/stream';
import { fetchEvents } from '../events/api';
import { syncScriptDefinitions } from '../scripts/definitions';
import { useScriptsStore } from '../scripts/store';
import { computeTimesOf, perfEnabled } from '../chart/perf';
import { localDataEpoch } from '../localdata/epoch';
import type { ChartSession } from '../chart/session';
import { runInSession, scopedOn } from '../store/chart';
import { useUiStore } from '../store/ui';
import { toHideMode } from '../toolbar/commands';
import { toast } from '../ui/Toast';
import { findIndicator, removeIndicators } from './actions';
import { IndicatorController, createIndicatorWorker, type ControllerOptions } from './controller';
import { loadFundamentals } from './fundamentals';
import { loadOptionsTerm } from './options';
import { openIndicatorSettings } from './menu';
import { ScriptRouterPort } from './sandbox/port';
import { effectiveInstancesOf } from './store';

type UiSnapshot = ReturnType<typeof useUiStore.getState>;

/** Left-toolbar hide button in "Hide indicators" / "Hide all" mode. */
const indicatorsHidden = (s: UiSnapshot) =>
  s.hideAll && ['indicators', 'all'].includes(toHideMode(s.groupTools.hide));

/** What a controller of this session draws on and reports to. */
type ControllerTarget = Pick<
  ControllerOptions,
  'chart' | 'runtime' | 'onError' | 'onStudiesLost' | 'profile' | 'onComputeTime' | 'orderFlow'
>;

/** An indicator worker for the session's symbol, with everything indicators can ask for. */
export function controllerFor(session: ChartSession, feed: DataFeed, target: ControllerTarget) {
  // User scripts run in their own sandboxes behind this port.
  const port = new ScriptRouterPort(createIndicatorWorker(), {
    getScript: (id) => useScriptsStore.getState().scripts.find((s) => s.id === id),
  });
  const controller = new IndicatorController({
    ...target,
    feed,
    worker: port,
    schedule: (fn) => requestAnimationFrame(fn),
    prepost: () => session.view.getState().prepost,
    chartType: () => session.view.getState().chartType,
    // Both only count up, so any change of either gives a new epoch.
    dataEpoch: () => replayFeed.epoch + localDataEpoch(),
    loadEvents: fetchEvents,
    loadFundamentals,
    loadOptions: loadOptionsTerm,
    replay: () => replayFeed.mode === 'replay',
  });
  return { controller, port };
}

/** Run the indicator worker for `chart` and keep it in sync with the app stores. */
export function attachIndicators(session: ChartSession, feed: DataFeed): () => void {
  const { controller: ctl, port } = controllerFor(session, feed, {
    chart: session.chart,
    runtime: session.indicatorRuntime,
    orderFlow: { fetchBars: fetchFlowBars, stream: getFlowStream() },
    onError: (message) => toast(message, 'error'),
    onStudiesLost: (ids) => runInSession(session.id, () => removeIndicators(ids)),
    profile: perfEnabled(),
    onComputeTime: (ms) => computeTimesOf(session.id).record(ms),
  });
  ctl.setHidden(indicatorsHidden(useUiStore.getState()));
  // The chart shows settings-dialog previews too (they are not persisted).
  const sync = () => ctl.sync(effectiveInstancesOf(session.indicators, session.preview));
  // Script stubs first (the controller looks definitions up), then the new
  // definitions applied (outputs, titles), then the sandboxes restarted.
  const syncScripts = () => {
    const changed = syncScriptDefinitions(useScriptsStore.getState().scripts);
    sync();
    for (const id of changed) port.reloadScript(id);
  };
  syncScripts();
  const offs = [
    useScriptsStore.subscribe(syncScripts),
    session.indicators.subscribe(sync),
    session.preview.subscribe(sync),
    useUiStore.subscribe((s) => ctl.setHidden(indicatorsHidden(s))),
    scopedOn(session)('studyDoubleClick', (e) => {
      // Compare overlays are studies too: they have no indicator settings.
      if (findIndicator(e.id)) openIndicatorSettings(e.id);
    }),
  ];
  return () => {
    offs.forEach((off) => off());
    ctl.destroy();
  };
}
