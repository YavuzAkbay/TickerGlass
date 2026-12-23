import { SquareFunction } from 'lucide-react';
import { forwardRef } from 'react';
import { commands, formatShortcut } from '../commands/registry';
import { useT } from '../i18n';
import { useIndicatorStore } from '../indicators/store';
import { PaletteButton } from './PaletteButton';
import { firstShortcut, useCommand } from './useCommand';

/** Center of the desktop top bar: the command box with the Indicators button inside it. */
export const SearchDeck = forwardRef<HTMLDivElement>(function SearchDeck(_, ref) {
  return (
    <div ref={ref} className="tb-deck">
      <PaletteButton />
      <IndicatorsButton />
    </div>
  );
});

/** "Indicators" with how many the active chart has; opens the indicator picker. */
function IndicatorsButton() {
  const t = useT();
  const count = useIndicatorStore((s) => s.instances.length);
  const shortcut = firstShortcut(useCommand('chart.indicators'));
  const label = t('topbar.indicators');
  return (
    <button
      type="button"
      className="tb-ind"
      aria-label={label}
      aria-description={count ? t('topbar.indicatorsOnChart', { count }) : undefined}
      aria-haspopup="dialog"
      data-tip={shortcut ? `${label}  ${formatShortcut(shortcut)}` : label}
      data-tip-side="bottom"
      onClick={() => commands.execute('chart.indicators')}
    >
      <SquareFunction size={16} strokeWidth={1.7} />
      <span className="tb-ind-label">{label}</span>
      {count ? <span className="tb-ind-count">{count}</span> : null}
    </button>
  );
}
