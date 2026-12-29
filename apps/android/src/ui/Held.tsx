import { useRef, type ReactElement, type ReactNode } from 'react';
import { FlintContext, useFlint } from '../flint';

/**
 * While it isn't `on` it keeps what it showed: a page out of sight isn't drawn for a change
 * elsewhere, and a screen on its way out still has the task that was just deleted.
 */
export function Held(props: { readonly on: boolean; readonly children: ReactNode }): ReactElement {
  const flint = useFlint();
  const held = useRef({ flint, children: props.children });
  if (props.on) held.current = { flint, children: props.children };
  return (
    <FlintContext.Provider value={held.current.flint}>
      {held.current.children}
    </FlintContext.Provider>
  );
}
