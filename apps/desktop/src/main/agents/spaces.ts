/**
 * D-190 Q12, Q26 (S3c): the spaces as agents see them. A space someone else is or was ever in is
 * read-only for agents unless Space settings allows changes; one Flint doesn't know yet (a synced
 * space before it has been read, or a read that failed) is read-only too: never open by default
 * (the S3 review). On this PC and Your devices spaces follow Personal (its Read-only is the master
 * switch, applied before any of this).
 */
import type { AgentSpace } from './api.js';

export function agentSpacesOf(input: {
  readonly spaces: readonly { readonly id: string; readonly name: string }[];
  /** Space settings' explicit choices, by space ID. */
  readonly choices: Readonly<Record<string, boolean>>;
  /** Spaces whose kind Flint has read. */
  readonly known: ReadonlySet<string>;
  /** Spaces someone else is or was in. */
  readonly shared: ReadonlySet<string>;
}): Map<string, AgentSpace> {
  return new Map(
    input.spaces
      .filter((space) => space.id !== 'personal')
      .map((space) => {
        const shared = input.shared.has(space.id);
        const writable = input.choices[space.id] ?? (input.known.has(space.id) && !shared);
        return [space.id, { name: space.name, shared, writable }];
      }),
  );
}
