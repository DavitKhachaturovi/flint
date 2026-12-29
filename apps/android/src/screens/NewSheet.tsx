import { type ReactElement } from 'react';
import type { IconName } from '../ui/icons';
import { NameSheet } from './Sheets';

export type NewKind = 'tasks' | 'note' | 'group';

/** The desktop's names (LIST-01). */
const KINDS: Readonly<
  Record<NewKind, { readonly text: string; readonly icon: IconName; readonly placeholder: string }>
> = {
  tasks: { text: 'New list', icon: 'lists', placeholder: 'List name' },
  note: { text: 'New note', icon: 'note', placeholder: 'Note name' },
  group: { text: 'New group', icon: 'folder', placeholder: 'Group name' },
};

/** The name of what the + menu makes (MOB-19). */
export function NewSheet(props: {
  readonly kind: NewKind;
  /** Why a name can't be used, or null. */
  readonly problem: (name: string) => string | null;
  readonly onMake: (name: string) => void;
  readonly onClose: () => void;
}): ReactElement {
  const { text, icon, placeholder } = KINDS[props.kind];
  return (
    <NameSheet
      title={text}
      onClose={props.onClose}
      field={{ icon, placeholder, action: text, problem: props.problem, onDone: props.onMake }}
    />
  );
}
