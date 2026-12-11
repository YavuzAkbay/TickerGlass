import { Rows3 } from 'lucide-react';
import { commands } from '../../commands/registry';
import { PanelEmpty } from '../../ui/PanelEmpty';
import { resolveActive } from '../../watchlist/model';
import { useWatchlistPrefs } from '../../watchlist/prefs';
import { useWatchlistStore } from '../../watchlist/store';
import { Toolbar } from '../watchlist/Toolbar';
import { WatchlistTable } from '../watchlist/WatchlistTable';
import '../watchlist/watchlist.css';

/** Watchlists: list switcher, sections, flags, sortable live quote columns. */
export function Watchlist() {
  const lists = useWatchlistStore((s) => s.lists);
  const activeId = useWatchlistPrefs((s) => s.activeId);
  const active = resolveActive(activeId, lists);

  return (
    <div className="wl-panel">
      <Toolbar />
      {active ? (
        <WatchlistTable key={active} listRef={active} />
      ) : (
        <PanelEmpty
          icon={Rows3}
          title="No watchlists"
          text="Create a list to track symbols."
          action={{ label: 'Create list', onClick: () => commands.execute('watchlist.create') }}
        />
      )}
    </div>
  );
}
