import { ArrowLeft, Download, MoreHorizontal, PanelRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useT } from '../../i18n';
import { ScreenSizeButton } from '../../navigator/SizeButton';
import { DropdownMenu, type MenuItem } from '../../ui/Menu';
import { IconButton } from '../../ui/IconButton';
import { useIsMobile } from '../../ui/useMediaQuery';
import { Segmented } from '../../ui/Segmented';
import type { ScreenerView } from '../screenerPrefs';

interface Props {
  onBack: () => void;
  onExportCsv: () => void;
  /** Extra page actions (bulk add, rows, columns, density). */
  extraItems?: MenuItem[];
  detailOpen: boolean;
  onToggleDetail: () => void;
  /** Table | Map | Plot switch (hidden when omitted). */
  view?: ScreenerView;
  onViewChange?: (view: ScreenerView) => void;
  /** "12 of 500 match". */
  count?: { text: string; title?: string | undefined };
  /** "Save and notify" (the saved screens menu). */
  save?: ReactNode;
  /** The snapshot date, said once (server mode). */
  stamp?: { text: string; title: string };
  /** Quiet snapshot state: update progress, live-only, out of date. */
  status?: ReactNode;
}

/** Top bar of the screener screen: back, title, match count, view, save, page actions. */
export function ScreenerHeader({
  onBack,
  onExportCsv,
  extraItems = [],
  detailOpen,
  onToggleDetail,
  view,
  onViewChange,
  stamp,
  status,
  count,
  save,
}: Props) {
  const t = useT();
  const phone = useIsMobile();
  const [menuBtn, setMenuBtn] = useState<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const items: MenuItem[] = [
    { label: t('scr.exportCsv'), icon: Download, onSelect: onExportCsv },
    // On a phone the detail is a sheet that every tap on a row opens: nothing to toggle.
    ...(phone
      ? []
      : [
          {
            label: t('scr.detailPane'),
            icon: PanelRight,
            checked: detailOpen,
            onSelect: onToggleDetail,
          },
        ]),
    ...extraItems,
  ];

  return (
    <header className="scr-header">
      <IconButton
        icon={ArrowLeft}
        label={t('scr.back')}
        tipSide="bottom"
        className="scr-back"
        data-testid="scr-back"
        onClick={onBack}
      />
      <h1 className="scr-title">{t('scr.title')}</h1>
      {count ? (
        <span className="scr-count" data-testid="scr-count" title={count.title}>
          {count.text}
        </span>
      ) : null}
      {stamp ? (
        <span className="scr-asof" data-testid="scr-asof" title={stamp.title}>
          {stamp.text}
        </span>
      ) : null}
      {status}
      <span className="scr-header-spacer" />
      {view && onViewChange ? (
        <Segmented
          label={t('hm.view')}
          testId="scr-view"
          value={view}
          onChange={onViewChange}
          options={[
            { value: 'table', label: t('hm.view.table') },
            { value: 'heatmap', label: t('scx.map') },
            { value: 'plot', label: t('scx.plot') },
          ]}
        />
      ) : null}
      {save}
      <ScreenSizeButton className="scr-head-btn" />
      <IconButton
        ref={setMenuBtn}
        icon={MoreHorizontal}
        label={t('scr.more')}
        tipSide="bottom"
        className="scr-head-btn"
        data-testid="scr-more"
        aria-haspopup="menu"
        onClick={() => setMenuOpen((o) => !o)}
      />
      <DropdownMenu
        anchor={menuBtn}
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        items={items}
        placement="bottom-end"
      />
    </header>
  );
}
