/** Which tasks a list's text holds (SYNC-01, SPACE-02). */
import { allTasks, parseDocument, serializeDocument } from '../format/document.js';

/** The IDs of a list's tasks, subtasks included. */
export function taskIds(text: string | null): Set<string> {
  return new Set(
    text === null ? [] : [...allTasks(parseDocument(text))].map(({ task }) => task.key),
  );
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
