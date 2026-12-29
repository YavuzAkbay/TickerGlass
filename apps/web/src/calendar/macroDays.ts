/** New York dates and times of economic releases. */

const ZONE = 'America/New_York';

// A zone, not a fixed offset: Intl applies US daylight saving time.
const dateParts = new Intl.DateTimeFormat('en-US', {
  timeZone: ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: ZONE,
  hour: 'numeric',
  minute: '2-digit',
});

/** New York date of an instant, `YYYY-MM-DD`. */
export function nyDay(sec: number): string {
  const parts = dateParts.formatToParts(sec * 1000);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** New York wall-clock time, `8:30 AM` (plain spaces). */
export function nyTime(sec: number): string {
  return clock.format(sec * 1000).replace(/\s/g, ' ');
}
