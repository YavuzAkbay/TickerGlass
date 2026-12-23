/** A drag this far down (or this share of the sheet) closes it. */
const DISTANCE = 120;
const SHARE = 0.3;
/** A shorter drag closes too when released this fast (px/ms). */
const FLICK = 0.5;
const FLICK_MIN = 24;

/** Whether a sheet of `height` px released `dy` px down at `velocity` px/ms closes. */
export function swipeCloses(dy: number, velocity: number, height: number): boolean {
  if (dy < FLICK_MIN || velocity < -0.1) return false;
  return velocity > FLICK || dy > Math.min(DISTANCE, height * SHARE);
}

/** Outlasts a sheet's exit, after which its drag offset can go unseen. */
const EXIT_DONE_MS = 250;

interface SheetStyle {
  transition: string;
  translate: string;
}

/**
 * Let go of a dragged sheet. Closing keeps it where the finger left it while it exits (the
 * stylesheet's own transition), then drops the offset for sheets that stay mounted; staying
 * open snaps back. Returns the pending timer, to cancel if the sheet is grabbed again.
 */
export function releaseSheet(
  style: SheetStyle,
  close: (() => void) | null,
  reduced: boolean,
): ReturnType<typeof setTimeout> {
  if (close) {
    style.transition = '';
    close();
    return setTimeout(() => (style.translate = ''), EXIT_DONE_MS);
  }
  style.transition = reduced ? 'none' : 'translate 160ms ease-out';
  style.translate = '';
  return setTimeout(() => (style.transition = ''), EXIT_DONE_MS);
}
