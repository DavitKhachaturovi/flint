/**
 * Independent requests side by side (SYNC-01, D-198): at most `limit` under way at a time, begun in
 * the order given. When one fails no other is begun, those under way end first (nothing of a run
 * is still going on after it), and the first failure is thrown.
 */
export async function atOnce<T>(
  items: Iterable<T>,
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  const failures: unknown[] = [];
  const lane = async (): Promise<void> => {
    while (failures.length === 0 && queue.length > 0) {
      try {
        await work(queue.shift() as T);
      } catch (error) {
        failures.push(error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, lane));
  if (failures.length > 0) throw failures[0];
}
