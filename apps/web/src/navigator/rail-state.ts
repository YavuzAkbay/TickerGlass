/** When the rail's overlay is open. Pointer and keyboard each hold it open on their own. */
export interface RailState {
  /** The pointer has rested on the rail long enough. */
  hover: boolean;
  /** Keyboard focus is inside the rail. */
  focus: boolean;
  /** Closed by Escape or a click; lasts until the pointer or the focus leaves. */
  dismissed: boolean;
}

export type RailEvent = 'hover' | 'leave' | 'focus' | 'blur' | 'dismiss';

export const RAIL_CLOSED: RailState = { hover: false, focus: false, dismissed: false };

export const isRailExpanded = (s: RailState): boolean => (s.hover || s.focus) && !s.dismissed;

export function railReducer(s: RailState, event: RailEvent): RailState {
  switch (event) {
    case 'hover':
      return { ...s, hover: true };
    case 'leave':
      // A dismissed focus hold is dropped too, so leaving never reopens the rail by itself.
      return { hover: false, focus: s.focus && !s.dismissed, dismissed: false };
    case 'focus':
      return { ...s, focus: true };
    case 'blur':
      return { ...s, focus: false, dismissed: s.hover && s.dismissed };
    case 'dismiss':
      return { ...s, dismissed: true };
  }
}
