import { useUiStore, WIDE_SECTIONS } from '../store/ui';

/** Switch what is open between docked beside the chart and filling the workspace. */
export function toggleSectionSize(): void {
  const s = useUiStore.getState();
  if (s.screen === 'watchlists') {
    // The docked watchlist is the Navigator section.
    s.closeScreen();
    s.showNav('watchlist');
  } else if (s.screen !== 'charts') s.setScreenDocked(!s.screenDocked);
  else if (s.navOpen && s.navSection === 'watchlist') s.openScreen('watchlists');
  else if (s.navOpen && WIDE_SECTIONS.includes(s.navSection)) s.setNavWide(!s.navWide);
}
