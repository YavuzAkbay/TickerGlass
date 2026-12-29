import { ArrowLeft, Info, LayoutGrid, MoreHorizontal, Plus, Search, Table2, X } from 'lucide-react';
import { useState, type RefObject } from 'react';
import type { ViewMode } from '../../heatmap/viewMode';
import { commands } from '../../commands/registry';
import { useT } from '../../i18n';
import { ScreenSizeButton } from '../../navigator/SizeButton';
import { ListSwitcher, listActionItems } from '../../sidebar/watchlist/ListSwitcher';
import '../../sidebar/watchlist/watchlist.css';
import '../../ui/section.css';
import { DropdownMenu, type MenuItem } from '../../ui/Menu';
import { IconButton } from '../../ui/IconButton';
import { useIsMobile } from '../../ui/useMediaQuery';
import { useDayChartPrefs } from '../daychart/prefs';
import { isFlagRef } from '../model';
import { useWatchlistPrefs } from '../prefs';
import type { ListRef } from '../types';
import { ListTabs } from './ListTabs';
import { useViewMenu } from './viewMenu';

/** The filter field, owned by the page (the table's Ctrl+F opens it too). */
export interface PageFilter {
  value: string;
  onChange: (value: string) => void;
  /** Narrow, the field hides behind an icon: is it open? */
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
}

interface Props {
  onBack: () => void;
  active: ListRef | null;
  onExportCsv: () => void;
  detailOpen: boolean;
  onToggleDetail: () => void;
  view: ViewMode;
  onViewChange: (view: ViewMode) => void;
  filter: PageFilter;
  inputRef: RefObject<HTMLInputElement | null>;
}

/** Back button and the (hidden) page title; all the first-run state needs. */
export function PageBack({ onBack }: { onBack: () => void }) {
  const t = useT();
  return (
    <>
      <IconButton
        icon={ArrowLeft}
        label={t('wlp.back')}
        tipSide="bottom"
        className="wlp-head-btn"
        data-testid="wlp-back"
        onClick={onBack}
      />
      <h1 className="sr-only">{t('wlp.title')}</h1>
    </>
  );
}

/** The screen's one row: back, the lists, and everything that acts on the view. */
export function PageHeader({
  onBack,
  active,
  onExportCsv,
  detailOpen,
  onToggleDetail,
  view,
  onViewChange,
  filter,
  inputRef,
}: Props) {
  const t = useT();
  const phone = useIsMobile();
  const [menuBtn, setMenuBtn] = useState<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const chartShown = useDayChartPrefs((s) => s.shown);
  const viewMenu = useViewMenu();

  const real = !!active && !isFlagRef(active);
  const items: MenuItem[] = [
    {
      label: t('wlp.addSymbol'),
      icon: Plus,
      onSelect: () => commands.execute('watchlist.searchAdd'),
    },
    ...(real
      ? ([
          { label: t('wlp.addSection'), onSelect: () => commands.execute('watchlist.addSection') },
        ] as MenuItem[])
      : []),
    { label: t('wlp.importList'), onSelect: () => commands.execute('watchlist.import') },
    { label: t('wlp.exportCsv'), onSelect: onExportCsv },
    { type: 'separator' },
    ...(view === 'table' ? viewMenu : []),
    {
      label: t('wlx.showChart'),
      checked: chartShown,
      onSelect: () => useDayChartPrefs.getState().toggle(),
    },
    ...(active
      ? ([
          { type: 'separator' as const },
          ...listActionItems(active).filter(
            (i) => 'label' in i && i.label !== 'Export list (.txt)',
          ),
        ] as MenuItem[])
      : []),
  ];

  const finding = filter.open || filter.value !== '';
  const viewButton = (mode: ViewMode, label: string, Icon: typeof Table2) => (
    <button
      type="button"
      aria-pressed={view === mode}
      aria-label={label}
      title={label}
      data-testid={`wlp-view-${mode}`}
      onClick={() => onViewChange(mode)}
    >
      <Icon size={14} strokeWidth={1.6} aria-hidden="true" />
      <span className="wlp-label">{label}</span>
    </button>
  );

  return (
    <header className="wlp-header" data-finding={finding || undefined}>
      <PageBack onBack={onBack} />
      <div className="wlp-lists">
        <ListTabs active={active} onPick={(ref) => useWatchlistPrefs.getState().setActive(ref)} />
        {/* Too narrow for tabs: the same lists behind one button. */}
        <div className="wlp-lists-switch">
          <ListSwitcher testId="wlp-switcher" />
        </div>
      </div>
      <IconButton
        icon={Search}
        label={t('wlp.filter')}
        className="wlp-head-btn wlp-find"
        data-testid="wlp-find"
        onClick={filter.onOpen}
      />
      <div className="wlp-filter">
        <Search size={14} aria-hidden="true" />
        <input
          ref={inputRef}
          value={filter.value}
          onChange={(e) => filter.onChange(e.target.value)}
          onBlur={() => {
            if (!filter.value) filter.onClose();
          }}
          placeholder={t('wlp.filter')}
          aria-label={t('wlp.filter')}
          spellCheck={false}
          data-testid="wlp-filter"
        />
        {filter.value ? (
          <button
            type="button"
            className="wlp-filter-clear"
            aria-label={t('wlp.clearFilter')}
            onClick={() => {
              filter.onChange('');
              inputRef.current?.focus();
            }}
          >
            <X size={12} />
          </button>
        ) : null}
      </div>
      <div
        className="sx-seg wlp-views"
        role="group"
        aria-label={t('hm.view')}
        data-testid="wlp-view"
      >
        {viewButton('table', t('hm.view.table'), Table2)}
        {viewButton('heatmap', t('hm.view.heatmap'), LayoutGrid)}
      </div>
      <button
        type="button"
        className="io-btn io-btn-primary wlp-add"
        aria-label={t('wlp.addSymbol')}
        title={t('wlp.addSymbol')}
        onClick={() => commands.execute('watchlist.searchAdd')}
      >
        <Plus size={14} />
        <span className="wlp-label">{t('wlp.addSymbol')}</span>
      </button>
      {/* On a phone the detail is a sheet that every tap on a row opens: nothing to toggle. */}
      {phone ? null : (
        <IconButton
          // The panel icon belongs to the dock button beside it.
          icon={Info}
          label={t('wlp.detailPane')}
          tipSide="bottom"
          active={detailOpen}
          className="wlp-head-btn"
          onClick={onToggleDetail}
        />
      )}
      <ScreenSizeButton className="wlp-head-btn" />
      <IconButton
        ref={setMenuBtn}
        icon={MoreHorizontal}
        label={t('wlp.more')}
        tipSide="bottom"
        className="wlp-head-btn"
        data-testid="wlp-more"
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
