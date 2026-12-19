import type { SupabaseClient } from "@supabase/supabase-js";
import { ownReceiptPath } from "./x1-session";
import type { Database } from "@/integrations/supabase/types";

/** Active-session authentication is enforced by the calling server function. */
export async function deleteOwnedReceipt(admin: SupabaseClient<Database>, receiptId: string, userId: string) {
  const receipt = await admin.from("receipts").select("id, storage_path, status").eq("id", receiptId).eq("user_id", userId).maybeSingle();
  if (receipt.error) throw new Error("Impossible de vérifier ce ticket.");
  if (!receipt.data) return { status: "not_found" as const };
  if (!ownReceiptPath(receipt.data.storage_path, userId)) throw new Error("Document hors du dossier autorisé.");
  const jobs = await admin.from("jobs").select("id").eq("receipt_id", receiptId).eq("status", "running");
  if (jobs.error) throw new Error("Impossible de vérifier le traitement.");
  if (receipt.data.status === "analyzing" || jobs.data.length > 0) return { status: "processing" as const };
  const watches = await admin.from("price_watches").select("id").eq("receipt_id", receiptId).eq("user_id", userId);
  if (watches.error) throw new Error("Impossible de vérifier les surveillances.");
  if (watches.data.length > 0) {
    const claims = await admin.from("refund_claims").select("id").in("watch_id", watches.data.map((w) => w.id));
    if (claims.error) throw new Error("Impossible de vérifier les remboursements.");
    if (claims.data.length > 0) return { status: "has_claim" as const };
  }
  const file = await admin.storage.from("receipts").remove([receipt.data.storage_path]);
  if (file.error) throw new Error("Impossible de supprimer le document. Réessayez.");
  const deleted = await admin.from("receipts").delete().eq("id", receiptId).eq("user_id", userId);
  if (deleted.error) throw new Error("Impossible de supprimer le ticket. Réessayez.");
  await admin.from("audit_log").insert({ actor_id: userId, action: "receipt.deleted", entity: "receipt", entity_id: receiptId });
  return { status: "deleted" as const };
}
