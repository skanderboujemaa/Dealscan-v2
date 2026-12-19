/** No fail-open on revoked session, unavailable RPC or malformed response. */
export async function assertActiveSession(check: () => PromiseLike<{ data: unknown; error: unknown }>): Promise<void> {
  let result: { data: unknown; error: unknown };
  try { result = await check(); }
  catch { throw new Error("Unauthorized: Session verification failed"); }
  if (result.error || result.data !== true) throw new Error("Unauthorized: Active session required");
}

/** Receipt objects are flat, owner-prefixed storage keys, never URLs or traversal paths. */
export function ownReceiptPath(path: string, owner: string): boolean {
  if (!owner || !path.startsWith(`${owner}/`)) return false;
  const name = path.slice(owner.length + 1);
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.includes('..') && !owner.includes('/') && !owner.includes('\\');
}
