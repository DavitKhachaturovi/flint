/** Which tasks a list's text holds (SYNC-01, SPACE-02). */
import {
  allTasks,
  isProvisionalKey,
  parseDocument,
  serializeDocument,
} from '../format/document.js';

/**
 * The IDs of a list's tasks, subtasks included. A checkbox without an ID (in a note) has none: the
 * same line elsewhere is another one.
 */
export function taskIds(text: string | null): Set<string> {
  if (text === null) return new Set();
  const keys = [...allTasks(parseDocument(text))].map(({ task }) => task.key);
  return new Set(keys.filter((key) => !isProvisionalKey(key)));
}

/** A list without these tasks (with their subtasks). */
export function withoutTasks(text: string, ids: ReadonlySet<string>): string {
  const document = parseDocument(text);
  return serializeDocument({
    ...document,
    blocks: document.blocks
      .filter((block) => block.kind !== 'task' || !ids.has(block.key))
      .map((block) =>
        block.kind === 'task'
          ? {
              ...block,
              children: block.children.filter(
                (child) => child.kind !== 'task' || !ids.has(child.key),
              ),
            }
          : block,
      ),
  });
}
