/** Stable UUID keyset pagination; never mistake a server-side row cap for exhaustion. */
export async function* uuidPages<T extends { id: string }>(
  read: (after: string | null) => PromiseLike<{ data: T[] | null; error: unknown }>,
): AsyncGenerator<T[]> {
  let after: string | null = null;
  for (;;) {
    const { data, error } = await read(after);
    if (error) throw error;
    if (!data?.length) return;
    for (const row of data) {
      if (!row.id || (after !== null && row.id <= after)) throw new Error("x1_invalid_keyset_order");
      after = row.id;
    }
    yield data;
  }
}
export async function allUuidPages<T extends { id: string }>(read: (after: string | null) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  for await (const page of uuidPages(read)) rows.push(...page);
  return rows;
}
export function chunks<T>(rows: readonly T[], size = 200): T[][] {
  if (!Number.isSafeInteger(size) || size < 1) throw new Error("x1_invalid_batch_size");
  const result: T[][] = [];
  for (let i = 0; i < rows.length; i += size) result.push(rows.slice(i, i + size));
  return result;
}
