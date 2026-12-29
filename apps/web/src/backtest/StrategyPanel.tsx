/**
 * Strategy tester: ready-made ideas first; then one strategy as a sentence with
 * a few sliders and its result, with the full editor folded away.
 */
import { strategyOperands, type Strategy } from '@tickerglass/backtest';
import { getIndicator } from '@tickerglass/indicators';
import { Copy, Lightbulb, MoreHorizontal, Pencil, Play, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { getChart, useChartStore } from '../store/chart';
import { useChartView } from '../store/chartView';
import { DropdownMenu } from '../ui/Menu';
import { confirmDialog, promptName } from '../ui/Prompt';
import { useAutoRun } from './autoRun';
import { describeStrategy, hasEntry } from './describe';
import { Fold } from './Fold';
import { ideaPatch, isBlank, knobs, warmup, type Idea } from './ideas';
import { IdeaList } from './IdeaList';
import { Knobs } from './Knobs';
import { Money } from './Money';
import { money } from './format';
import { Notice, Report } from './Report';
import { repaints } from './operands';
import { Rules } from './Rules';
import { showRun } from './run';
import { activeStrategy, useBacktestRun, useStrategies } from './store';
import '../ui/section.css';
import './backtest.css';

interface View {
  id: string | null;
  /** The ideas screen is up. */
  ideas: boolean;
  rules: boolean;
  money: boolean;
}

export function StrategyPanel() {
  const t = useT();
  const strategies = useStrategies((s) => s.strategies);
  const strategy = useStrategies(activeStrategy);
  const store = useStrategies.getState();
  const run = useBacktestRun((s) => s.run);
  const error = useBacktestRun((s) => s.error);
  const problem = useBacktestRun((s) => s.problem);
  const symbol = useChartView((s) => s.symbol);
  const interval = useChartView((s) => s.interval);
  const currency = useChartStore((s) => s.symbolInfo?.currency ?? null);
  const { pending, manual, runNow } = useAutoRun(strategy);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLButtonElement | null>(null);
  const [view, setView] = useState<View | null>(null);
  const rulesAt = useRef<HTMLDivElement>(null);

  // Decided once per strategy, so the screen never changes under the user's hands.
  if (view?.id !== (strategy?.id ?? null))
    setView({
      id: strategy?.id ?? null,
      ideas: !strategy || isBlank(strategy),
      rules: false,
      money: false,
    });
  const ideas = !strategy || (view?.ideas ?? isBlank(strategy));
  const patchView = (patch: Partial<View>) => setView((v) => (v ? { ...v, ...patch } : v));

  const shownRun = run && strategy && run.strategyId === strategy.id ? run : null;
  const stale = !!shownRun && (shownRun.symbol !== symbol || shownRun.interval !== interval);

  // Markers belong to the shown run; switching strategy clears them.
  useEffect(() => {
    if (!shownRun) showRun(getChart(), null);
  }, [shownRun]);

  /** The untouched strategy if one is open, else a new one. */
  const target = (name?: string): Strategy => {
    if (strategy && isBlank(strategy)) {
      if (name && !strategies.some((s) => s.name === name)) store.update(strategy.id, { name });
      return strategy;
    }
    return store.create(name);
  };
  const pick = (idea: Idea) => {
    const { id } = target(t(idea.name));
    store.update(id, ideaPatch(idea));
    setView({ id, ideas: false, rules: false, money: false });
  };
  const build = () => {
    const { id } = target();
    setView({ id, ideas: false, rules: true, money: false });
  };

  if (!strategy || ideas)
    return (
      <div className="sx bt-panel">
        <IdeaList
          symbol={symbol}
          onPick={pick}
          onBuild={build}
          back={
            strategy && !isBlank(strategy)
              ? { name: strategy.name, run: () => patchView({ ideas: false }) }
              : null
          }
        />
      </div>
    );

  const rename = async () => {
    const name = await promptName({
      title: 'Rename strategy',
      initial: strategy.name,
      okLabel: 'Rename',
    });
    if (name) store.update(strategy.id, { name: name.slice(0, 200) });
  };

  const redrawn = [
    ...new Set(
      strategyOperands(strategy)
        .filter(repaints)
        .map((o) => getIndicator(o.type)!.name),
    ),
  ];
  const missing = shownRun?.missing[0];
  const { commission } = strategy.settings;
  const summary = t('stx.money.summary', {
    capital: money(strategy.settings.initialCapital, currency),
    commission:
      commission.mode === 'percent' ? `${commission.value}%` : money(commission.value, currency),
  });
  const openRules = () => {
    patchView({ rules: true });
    // Already open counts too: bring it back into view.
    rulesAt.current?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <div className="sx bt-panel">
      <div className="bt-cols">
        <div className="bt-side">
          <div className="bt-bar">
            <select
              className="io-input bt-pick"
              aria-label={t('stx.strategyPick')}
              value={strategy.id}
              onChange={(e) => store.setActive(e.target.value)}
            >
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <button
              ref={setMenuAnchor}
              type="button"
              className="io-icon-btn"
              aria-label={t('stx.actions')}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((o) => !o)}
            >
              <MoreHorizontal size={16} />
            </button>
            <DropdownMenu
              anchor={menuAnchor}
              open={menuOpen}
              onClose={() => setMenuOpen(false)}
              placement="bottom-end"
              items={[
                {
                  label: t('stx.newIdea'),
                  icon: Lightbulb,
                  onSelect: () => patchView({ ideas: true }),
                },
                { label: t('stx.rename'), icon: Pencil, onSelect: () => void rename() },
                {
                  label: t('stx.duplicate'),
                  icon: Copy,
                  onSelect: () => store.duplicate(strategy.id),
                },
                { type: 'separator' },
                {
                  label: t('stx.delete'),
                  icon: Trash2,
                  danger: true,
                  onSelect: () =>
                    void confirmDialog({
                      title: 'Delete strategy',
                      message: `Delete "${strategy.name}"?`,
                      okLabel: 'Delete',
                      danger: true,
                    }).then((ok) => ok && store.remove(strategy.id)),
                },
              ]}
            />
          </div>
          <p className="bt-say" data-testid="bt-say">
            {describeStrategy(strategy, t)}
          </p>
          {hasEntry(strategy) ? (
            <Knobs knobs={knobs(strategy)} onChange={(p) => store.update(strategy.id, p)} />
          ) : null}
          {redrawn.length ? (
            <p className="rs-error bt-absent" role="status">
              {t('stx.repaints', { titles: redrawn.join(', ') })}
            </p>
          ) : null}
          <div ref={rulesAt}>
            <Fold
              title={t('stx.rules')}
              open={view?.rules ?? false}
              onToggle={() => patchView({ rules: !view?.rules })}
            >
              <Rules
                key={strategy.id}
                strategy={strategy}
                onChange={(p) => store.update(strategy.id, p)}
              />
            </Fold>
          </div>
          <Fold
            title={t('stx.money')}
            summary={summary}
            open={view?.money ?? false}
            onToggle={() => patchView({ money: !view?.money })}
          >
            <Money
              settings={strategy.settings}
              onChange={(settings) => store.update(strategy.id, { settings })}
            />
          </Fold>
        </div>

        <div className="bt-results" aria-busy={pending}>
          {manual ? (
            <Notice action={{ label: t('stx.run'), run: runNow }}>
              <Play size={12} aria-hidden="true" /> {t('stx.slow')}
            </Notice>
          ) : null}
          {error ? (
            <div role="alert">
              <Notice
                action={
                  problem === 'chartType'
                    ? {
                        label: t('stx.toCandles'),
                        run: () => useChartView.getState().set({ chartType: 'candles' }),
                      }
                    : { label: t('nav.retry'), run: runNow }
                }
              >
                {error}
              </Notice>
            </div>
          ) : null}
          <span className="sr-only" role="status">
            {pending ? t('stx.updating') : ''}
          </span>
          {missing ? (
            <Notice action={{ label: t('stx.rules'), run: openRules }}>
              {t('stx.missing', {
                title: missing.title,
                reason: shownRun?.problems[0]?.message ?? t('stx.missingPlain'),
              })}
            </Notice>
          ) : shownRun ? (
            <div className="bt-report" data-old={pending || stale || undefined}>
              <Report
                run={shownRun}
                stale={stale}
                currency={currency}
                need={warmup(strategy)}
                onChangeRules={openRules}
              />
            </div>
          ) : error ? null : !hasEntry(strategy) ? (
            <Notice action={{ label: t('stx.rules'), run: openRules }}>{t('stx.needRule')}</Notice>
          ) : (
            <p className="sx-hint bt-wait">{t('stx.updating')}</p>
          )}
        </div>
      </div>
    </div>
  );
}
