import { describe, expect, it } from "vitest";
import { deleteOwnedReceipt } from "@/lib/receipt-delete.server";

function fixture({ owner = "owner", running = false, claim = false, storageError = false, path = "owner/file.jpg" } = {}) {
  const writes: string[] = [];
  const filters: Record<string, unknown> = {};
  const admin = {
    from(table: string) {
      let deleting = false;
      const result = () => ({ error: null, data: table === "jobs" ? (running ? [{ id: "j" }] : []) : table === "price_watches" ? [{ id: "w" }] : table === "refund_claims" ? (claim ? [{ id: "c" }] : []) : null });
      const chain = {
        select: () => chain,
        eq: (key: string, value: unknown) => { if (table === "receipts") filters[key] = value; return chain; },
        in: () => chain,
        maybeSingle: async () => ({ error: null, data: filters["user_id"] === owner ? { id: "r", storage_path: path, status: "analyzed" } : null }),
        delete: () => { deleting = true; return chain; },
        insert: async () => { writes.push(table); return { error: null }; },
        then: (resolve: (value: unknown) => unknown) => { if (deleting) writes.push(table); return Promise.resolve(result()).then(resolve); },
      };
      return chain;
    },
    storage: { from: () => ({ remove: async (paths: string[]) => { writes.push(...paths); return { error: storageError ? new Error("storage") : null }; } }) },
  };
  return { admin: admin as never, writes, filters };
}

describe("suppression d'un ticket", () => {
  it("refuse le ticket d'un autre utilisateur sans écriture", async () => {
    const f = fixture();
    expect(await deleteOwnedReceipt(f.admin, "r", "other")).toEqual({ status: "not_found" });
    expect(f.writes).toEqual([]);
  });
  it("refuse un chemin de stockage appartenant à un tiers sans écriture", async () => {
    const f = fixture({ path: "other/file.jpg" });
    await expect(deleteOwnedReceipt(f.admin, "r", "owner")).rejects.toThrow("dossier autorisé");
    expect(f.writes).toEqual([]);
  });
  it("préserve une analyse en cours", async () => {
    const f = fixture({ running: true });
    expect(await deleteOwnedReceipt(f.admin, "r", "owner")).toEqual({ status: "processing" });
    expect(f.writes).toEqual([]);
  });
  it("préserve toute demande de remboursement", async () => {
    const f = fixture({ claim: true });
    expect(await deleteOwnedReceipt(f.admin, "r", "owner")).toEqual({ status: "has_claim" });
    expect(f.writes).toEqual([]);
  });
  it("supprime uniquement le document privé et le ticket, et journalise", async () => {
    const f = fixture();
    expect(await deleteOwnedReceipt(f.admin, "r", "owner")).toEqual({ status: "deleted" });
    expect(f.writes).toEqual(["owner/file.jpg", "receipts", "audit_log"]);
    expect(f.filters).toMatchObject({ id: "r", user_id: "owner" });
  });
  it("conserve le ticket si le document ne peut pas être supprimé", async () => {
    const f = fixture({ storageError: true });
    await expect(deleteOwnedReceipt(f.admin, "r", "owner")).rejects.toThrow("document");
    expect(f.writes).toEqual(["owner/file.jpg"]);
  });
});
