import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { UnlockResult } from '../../shared/ipc.js';
import { LockIcon } from './icons.js';
import { SyncDialog } from './Sync.js';

/**
 * NOTE-11 (D-216, mockup 23): a locked note's page: that it is locked, and Unlock (Windows Hello).
 * Its text isn't in this window: main gives it only once Windows Hello said yes. `ask`: the user
 * just opened the note, so Windows asks at once; answered once, with `onAsked`.
 */
export function LockedNote(props: {
  readonly id: string;
  readonly ask: () => boolean;
  readonly onProblem: (problem: string) => void;
}): ReactElement {
  const { id } = props;
  const [hello, setHello] = useState<'available' | 'none' | 'busy' | null>(null);
  const [asking, setAsking] = useState(false);
  const here = useRef(true);
  const unlock = async (): Promise<void> => {
    if (asking) return;
    setAsking(true);
    const result: UnlockResult = await window.flintMain.unlockNote(id).catch(() => 'failed');
    if (!here.current) return;
    setAsking(false);
    if (result === 'none') setHello('none');
    if (result === 'failed') props.onProblem('Windows Hello couldn’t be asked. Try again');
  };
  const latest = useRef({ unlock, ask: props.ask });
  latest.current = { unlock, ask: props.ask };
  useEffect(() => {
    here.current = true;
    const look = (): void =>
      void window.flintMain.lockSetup().then((setup) => {
        if (!here.current || !setup) return;
        setHello(setup.hello);
        if (setup.hello !== 'none' && latest.current.ask()) void latest.current.unlock();
      });
    look();
    // Back from Windows' settings: it may be set up now.
    window.addEventListener('focus', look);
    return () => {
      here.current = false;
      window.removeEventListener('focus', look);
    };
  }, []);
  const none = hello === 'none';
  return (
    <div className="locked-note">
      <span className="locked-pad">
        <LockIcon size={22} />
      </span>
      <span className="locked-text" key={none ? 'none' : 'locked'}>
        {none ? 'Set up Windows Hello to open this note here' : 'This note is locked'}
      </span>
      {none ? (
        <button
          type="button"
          className="secondary-button"
          onClick={() => window.flintMain.helloSettings()}
        >
          Open Windows settings
        </button>
      ) : (
        <button
          type="button"
          className="primary-button"
          disabled={asking}
          onClick={() => void unlock()}
        >
          Unlock
        </button>
      )}
    </div>
  );
}

/** What is asked before a lock goes on for the first time, or comes off for a shared space. */
export type LockQuestion =
  | { readonly kind: 'lock'; readonly id: string; readonly name: string }
  | {
      readonly kind: 'move';
      readonly name: string;
      readonly space: string;
      readonly move: () => void;
    };

export function LockDialog(props: {
  readonly question: LockQuestion;
  readonly onLock: (id: string) => void;
  readonly onClose: () => void;
}): ReactElement {
  const { question } = props;
  const locks = question.kind === 'lock';
  const title = locks
    ? `Lock “${question.name}”?`
    : `Move “${question.name}” to ${question.space}?`;
  return (
    <SyncDialog label={title} className="space-dialog" onClose={props.onClose}>
      {(close) => (
        <>
          <div className="space-dialog-head">
            <span className="locked-pad">
              <LockIcon size={18} />
            </span>
            <div className="space-dialog-titles">
              <span className="space-dialog-title">{title}</span>
              {locks ? (
                <>
                  <span className="space-dialog-text">
                    Only its title shows until you unlock it with Windows Hello.
                  </span>
                  <span className="space-dialog-text">
                    The file itself isn’t encrypted: anyone who can open your Flint folder or your
                    Drive can read it. Don’t keep passwords in it.
                  </span>
                </>
              ) : (
                <span className="space-dialog-text">
                  Its lock comes off: the people in {question.space} can read it.
                </span>
              )}
            </div>
          </div>
          <div className="sync-dialog-foot">
            <div className="sync-dialog-buttons">
              <button type="button" className="quiet-button" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => {
                  if (locks) props.onLock(question.id);
                  else question.move();
                  close();
                }}
              >
                {locks ? 'Lock' : 'Move'}
              </button>
            </div>
          </div>
        </>
      )}
    </SyncDialog>
  );
}
