import { useT } from '../i18n';
import type { DayGroup } from './days';

/** "Today", "Tomorrow", else "Wed, Dec 3" (the group's date, `t` being its 00:00 UTC). */
export function useDayLabel() {
  const t = useT();
  return (g: Pick<DayGroup, 't' | 'offset'>): string => {
    if (g.offset === 0) return t('calendar.today');
    if (g.offset === 1) return t('calendar.tomorrow');
    return new Date(g.t * 1000).toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
  };
}
