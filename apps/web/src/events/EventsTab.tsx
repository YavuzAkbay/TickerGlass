/** Settings -> Events tab. Changes apply immediately (`events.prefs`). */
import { Section, Setting } from '../dialogs/controls';
import { usePortfolio } from '../portfolio/store';
import { useEventPrefs } from './prefs';

export function EventsTab() {
  const prefs = useEventPrefs();
  const overlay = usePortfolio((s) => s.chartOverlay);
  return (
    <>
      <Section title="On the chart">
        <Setting
          checked={prefs.dividends}
          label="Dividends (D)"
          onChange={(dividends) => prefs.set({ dividends })}
        />
        <Setting
          checked={prefs.splits}
          label="Splits (S)"
          onChange={(splits) => prefs.set({ splits })}
        />
        <Setting
          checked={prefs.earnings}
          label="Earnings (E), including the next expected date"
          onChange={(earnings) => prefs.set({ earnings })}
        />
        <Setting
          checked={prefs.insiders}
          label="Insider buys and sells (B, S), open-market Form 4 trades of US stocks"
          onChange={(insiders) => prefs.set({ insiders })}
        />
      </Section>
      <Section title="Portfolio">
        <Setting
          checked={overlay}
          label="Your buys and sells, and the average cost of an open position"
          onChange={(chartOverlay) => usePortfolio.getState().set({ chartOverlay })}
        />
      </Section>
    </>
  );
}
