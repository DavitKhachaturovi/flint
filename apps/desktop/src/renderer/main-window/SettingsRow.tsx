/** Settings' rows and their choices (APP-11, D-100), shared by its page and Sync & accounts. */
import type { ReactElement, ReactNode } from 'react';

export function Choice<T extends string | number | boolean | null>(props: {
  readonly value: T;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly label: string;
  readonly onChange: (value: T) => void;
}): ReactElement {
  return (
    <div className="trash-tabs settings-choice" role="radiogroup" aria-label={props.label}>
      {props.options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          role="radio"
          aria-checked={option.value === props.value}
          className={option.value === props.value ? 'trash-tab on' : 'trash-tab'}
          onClick={() => props.onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** One setting: its name, what it does, its control; hidden while the filter doesn't match. */
export interface RowProps {
  readonly name: string;
  /** The name as it is drawn, when it is more than its text (an account's provider and address). */
  readonly label?: ReactNode;
  readonly note?: ReactNode;
  readonly filter: string;
  /** More words the filter finds it by. */
  readonly words?: string;
  readonly children?: ReactNode;
  /** SYNC-01: a tile before the name (the Google account, the cloud). */
  readonly lead?: ReactNode;
  readonly className?: string;
  /** AGENT-05: more under the note (a status line, what an action said). */
  readonly extra?: ReactNode;
  readonly id?: string;
}

/** Whether a row's name, note or words hold the filter (a section's sub-list follows its row). */
export function rowMatches(
  props: Pick<RowProps, 'name' | 'note' | 'words'>,
  filter: string,
): boolean {
  const { name, note, words = '' } = props;
  return (
    filter === '' ||
    `${name} ${typeof note === 'string' ? note : ''} ${words}`.toLowerCase().includes(filter)
  );
}

export function Row(props: RowProps): ReactElement | null {
  const { name, note, filter, children, lead, extra } = props;
  if (!rowMatches(props, filter)) return null;
  const text = (
    <div className="settings-text">
      <span className="settings-name">{props.label ?? name}</span>
      {note && <span className="settings-note">{note}</span>}
      {extra}
    </div>
  );
  return (
    <div
      className={props.className ? `settings-row ${props.className}` : 'settings-row'}
      id={props.id}
    >
      {lead ? (
        <div className="settings-lead">
          {lead}
          {text}
        </div>
      ) : (
        text
      )}
      {children && <div className="settings-control">{children}</div>}
    </div>
  );
}
