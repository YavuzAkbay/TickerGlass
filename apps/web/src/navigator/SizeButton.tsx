import { Maximize2, PanelRight } from 'lucide-react';
import { useT } from '../i18n';
import { useUiStore } from '../store/ui';
import { IconButton } from '../ui/IconButton';
import { useIsMobile } from '../ui/useMediaQuery';
import { toggleSectionSize } from './size';

/** Header button of a screen or section: dock it beside the chart, or expand it. */
export function SizeButton({ wide, className }: { wide: boolean; className?: string | undefined }) {
  const t = useT();
  if (useIsMobile()) return null;
  return (
    <IconButton
      icon={wide ? PanelRight : Maximize2}
      label={t(wide ? 'nav.dock' : 'nav.expandSection')}
      tipSide="bottom"
      {...(className ? { className } : {})}
      data-testid="section-size"
      onClick={toggleSectionSize}
    />
  );
}

/** `SizeButton` for the screens (Market, Screener, Watchlists). */
export function ScreenSizeButton({ className }: { className?: string | undefined }) {
  const docked = useUiStore((s) => s.screenDocked);
  const watchlists = useUiStore((s) => s.screen === 'watchlists');
  return <SizeButton wide={watchlists || !docked} className={className} />;
}
