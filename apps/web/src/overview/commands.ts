import { commands, type Command } from '../commands/registry';
import { useUiStore } from '../store/ui';

/** Palette/shortcut entry points of the market overview screen. */
export function registerOverviewCommands(): () => void {
  const category = 'Overview';
  const list: Command[] = [
    {
      id: 'view.overview',
      title: 'Open market overview',
      category,
      shortcut: 'Alt+Shift+O',
      run: () => useUiStore.getState().openScreen('overview'),
    },
    {
      id: 'view.overview.close',
      title: 'Close market overview',
      category,
      enabled: () => useUiStore.getState().screen === 'overview',
      run: () => useUiStore.getState().closeScreen(),
    },
  ];
  return commands.register(list);
}
