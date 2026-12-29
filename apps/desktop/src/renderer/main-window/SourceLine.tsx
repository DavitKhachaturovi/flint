import { useEffect, useRef, type ReactElement } from 'react';
import { usePresence } from '../ui/presence.js';

const ON = ['source'] as const;
const NONE = [] as const;
const keyOf = (item: string): string => item;

/**
 * NOTE-09, D-203: the quiet line over a note's text while it is in Source mode, with the way back:
 * Ctrl+Shift+E pressed by accident turned pictures into text and nothing said why. It stays at the
 * top while the note scrolls, eases in and out when the mode changes, and is simply there when a
 * note already in Source mode opens.
 */
export function SourceLine(props: {
  readonly on: boolean;
  readonly onOff: () => void;
}): ReactElement {
  const { on, onOff } = props;
  const { entries, gone } = usePresence<string>(on ? ON : NONE, keyOf);
  /** In Source mode since the note opened: no easing in. */
  const opened = useRef(on);
  useEffect(() => {
    if (!on) opened.current = false;
  }, [on]);
  return (
    <>
      {entries.map(({ key, leaving }) => (
        <div
          key={key}
          className={`note-source${leaving ? ' leaving' : opened.current ? ' still' : ''}`}
          role="status"
          onAnimationEnd={(event) => {
            if (leaving && event.target === event.currentTarget) gone(key);
          }}
        >
          <span>Source mode</span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            title="Show the note formatted again (Ctrl+Shift+E)"
            // The caret stays in the note.
            onMouseDown={(event) => event.preventDefault()}
            onClick={onOff}
          >
            Turn off
          </button>
        </div>
      ))}
    </>
  );
}
