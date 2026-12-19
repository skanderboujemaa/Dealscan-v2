// Loi 25 — opérations serveur de la V1 (schéma db/v1). Le serveur est la seule autorité ; ordre imposé :
// la base d'abord (les fichiers à effacer entrent dans file_deletions dans la même transaction), le stockage ensuite.

type Result<T> = { data: T | null; error: { message: string } | null };
/** Sous-ensemble du client Supabase « service role » utilisé ici (injectable pour les tests). */
export type V1Admin = {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<Result<unknown>>;
  from(table: "file_deletions"): {
    select(columns: string): {
      order(
        column: string,
        o: { ascending: boolean },
      ): { limit(n: number): PromiseLike<Result<FileDeletion[]>> };
    };
    delete(): { in(column: string, values: number[]): PromiseLike<Result<null>> };
    update(values: Record<string, unknown>): {
      in(column: string, values: number[]): PromiseLike<Result<null>>;
    };
  };
  storage: { from(bucket: string): { remove(paths: string[]): PromiseLike<Result<unknown>> } };
  auth: { admin: { deleteUser(id: string): PromiseLike<{ error: { message: string } | null }> } };
};
export type FileDeletion = {
  id: number;
  bucket: "receipts" | "proofs";
  path: string;
  attempts: number;
};

/** Efface réellement les fichiers en attente. Un échec de stockage laisse la ligne en file (avec l'erreur) pour réessayer. */
export async function processFileDeletions(admin: V1Admin, limit = 200) {
  const { data, error } = await admin
    .from("file_deletions")
    .select("id,bucket,path,attempts")
    .order("id", { ascending: true })
    .limit(limit);
  if (error) throw new Error("file_deletions_unreadable");
  const rows = data ?? [];
  let removed = 0;
  let failed = 0;
  for (const bucket of ["receipts", "proofs"] as const) {
    const batch = rows.filter((r) => r.bucket === bucket);
    if (!batch.length) continue;
    const ids = batch.map((r) => r.id);
    const res = await admin.storage.from(bucket).remove(batch.map((r) => r.path));
    if (res.error) {
      failed += batch.length;
      const attempts = Math.max(...batch.map((r) => r.attempts)) + 1;
      await admin
        .from("file_deletions")
        .update({ attempts, last_error: res.error.message.slice(0, 200) })
        .in("id", ids);
      continue;
    }
    const del = await admin.from("file_deletions").delete().in("id", ids);
    if (del.error) throw new Error("file_deletions_not_cleared");
    removed += batch.length;
  }
  return { removed, failed };
}

/** Suppression du compte : le compte et toutes ses lignes d'abord (cascade + file d'effacement), les fichiers ensuite.
 * Si la base refuse, aucun fichier n'est touché. */
export async function deleteAccount(admin: V1Admin, userId: string) {
  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) throw new Error("account_delete_failed");
  const files = await processFileDeletions(admin);
  return { status: "deleted" as const, ...files };
}

/** Efface les tickets dont le délai d'ajustement est passé (tout, même une réclamation en cours), puis leurs fichiers. */
export async function purgeExpiredReceipts(admin: V1Admin, today?: string, limit = 100) {
  const { data, error } = await admin.rpc("v1_purge_expired_receipts", {
    p_today: today ?? null,
    p_limit: limit,
  });
  if (error || typeof data !== "number") throw new Error("purge_failed");
  const files = await processFileDeletions(admin);
  return { receipts: data, ...files };
}

/** Export complet (profil, tickets, lectures, lignes, surveillances, prix vus, opportunités, remboursements, notifications…). */
export async function exportUserData(admin: V1Admin, userId: string) {
  const { data, error } = await admin.rpc("v1_export_user", { p_user: userId });
  if (error || !data || typeof data !== "object") throw new Error("export_failed");
  return data as Record<string, unknown>;
}
