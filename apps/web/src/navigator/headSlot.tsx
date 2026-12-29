import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * Where the open section may put its own controls in the panel header. Null outside the Navigator
 * (tests), and on phones for most sections: the controls then render in place.
 */
export const HeadSlotContext = createContext<HTMLElement | null>(null);

/** Shows `children` in the header of the Navigator panel. */
export function HeadActions({ children }: { children: ReactNode }) {
  const slot = useContext(HeadSlotContext);
  return slot ? createPortal(children, slot) : <>{children}</>;
}
