/** Thrown when a list returns the same next_cursor twice, which would otherwise page forever. */
export class CursorRepeatedError extends Error {
  constructor(readonly cursor: string) {
    super(`list returned the same cursor twice: ${cursor}`);
    this.name = "CursorRepeatedError";
  }
}

/** One page of a cursor-paginated list. */
export interface Page<T> {
  items: readonly T[];
  nextCursor: string | null | undefined;
}

/**
 * Iterates over every item of a cursor-paginated list, fetching pages as
 * needed. `fetchPage` gets `undefined` for the first page. Iteration stops
 * after a page whose cursor is null or empty, on the first error, or when the
 * loop breaks.
 *
 * ```ts
 * for await (const item of paginate(async (cursor) => {
 *   const page = unwrap(await mb.GET("/projects/{projectId}/items", { params: { path: { projectId }, query: { cursor } } }));
 *   return { items: page.items, nextCursor: page.next_cursor };
 * })) {
 *   console.log(item.title);
 * }
 * ```
 */
export async function* paginate<T>(
  fetchPage: (cursor: string | undefined) => Promise<Page<T>>,
  options: { signal?: AbortSignal } = {},
): AsyncGenerator<T, void, undefined> {
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    options.signal?.throwIfAborted();
    const page = await fetchPage(cursor);
    yield* page.items;
    const next = page.nextCursor;
    if (!next) return;
    if (seen.has(next)) throw new CursorRepeatedError(next);
    seen.add(next);
    cursor = next;
  }
}
