import { useT } from '../../i18n';
import type { MenuItem } from '../../ui/Menu';
import { useIsCoarsePointer } from '../../ui/useMediaQuery';
import { columnsMenu } from '../columns/columnsMenu';
import { deleteColumnPreset, saveColumnPreset } from '../columns/presetActions';
import { PAGE_COLUMNS } from './pageColumns';
import { useWatchlistPagePrefs, type Density } from './pagePrefs';

/** The table's own entries of the page's ⋯ menu: Columns and Row density. */
export function useViewMenu(): MenuItem[] {
  const t = useT();
  const coarse = useIsCoarsePointer();
  const columns = useWatchlistPagePrefs((s) => s.columns);
  const sort = useWatchlistPagePrefs((s) => s.sort);
  const widths = useWatchlistPagePrefs((s) => s.widths);
  const presets = useWatchlistPagePrefs((s) => s.presets);
  const perList = useWatchlistPagePrefs((s) => s.perList);
  const density = useWatchlistPagePrefs((s) => s.density);
  const prefs = () => useWatchlistPagePrefs.getState();

  const columnItems = columnsMenu({
    surface: 'page',
    columns,
    presets,
    onToggle: (id) => prefs().toggleColumn(id),
    onApply: (cols, w, preset) =>
      preset ? prefs().applyPreset(preset) : prefs().setColumns(cols, w),
    onSavePreset: () => void saveColumnPreset(columns, widths, 'page'),
    onDeletePreset: deleteColumnPreset,
    clearSort: { disabled: !sort, onSelect: () => prefs().setSort(null) },
    extra: [
      // Touch has no header drag (and no Alt+Arrows): the same moves as menu entries.
      ...(coarse
        ? ([
            {
              label: t('wlp.moveColumns'),
              submenu: columns.map((id, i): MenuItem => ({
                label: PAGE_COLUMNS[id].title,
                submenu: [
                  {
                    label: t('wlp.moveLeft'),
                    disabled: i === 0,
                    onSelect: () => prefs().moveColumn(id, i - 1),
                  },
                  {
                    label: t('wlp.moveRight'),
                    disabled: i === columns.length - 1,
                    onSelect: () => prefs().moveColumn(id, i + 1),
                  },
                ],
              })),
            },
          ] as MenuItem[])
        : []),
      { type: 'separator' },
      { label: t('wlp.perList'), checked: perList, onSelect: () => prefs().setPerList(!perList) },
      {
        label: t('wlp.resetWidths'),
        disabled: Object.keys(widths).length === 0,
        onSelect: () => prefs().resetWidths(),
      },
    ],
  });

  const densityItem = (value: Density, label: string): MenuItem => ({
    label,
    checked: density === value,
    onSelect: () => prefs().setDensity(value),
  });

  return [
    { label: t('wlp.columns'), submenu: columnItems },
    {
      label: t('wlp.density'),
      submenu: [
        densityItem('compact', t('wlp.densityCompact')),
        densityItem('cozy', t('wlp.densityCozy')),
      ],
    },
  ];
}
