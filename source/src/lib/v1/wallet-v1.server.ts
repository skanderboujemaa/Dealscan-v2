// Déclaration du client (demande faite, refus, remboursement obtenu avec preuve), Wallet et Accueil V1.
// Le serveur revérifie la preuve (taille, empreinte) ; la base écrit tout ou rien (v1_declare_refund).
import { checkReceiptFile, sha256Hex } from "../receipt-file";
import { isV1ReceiptType } from "./receipt-v1";
import type { V1Db } from "./receipts-v1.server";
import {
  DECLARE_RESULTS,
  parseWallet,
  proofStoragePath,
  type DeclarableStatus,
  type DeclareResult,
} from "./wallet-v1";

export type ProofInput = { hash: string; mime: string; size: number };

export const proofFileOk = (mime: string, size: number) =>
  checkReceiptFile(mime, size).ok && isV1ReceiptType(mime);

export async function declareRefund(
  admin: V1Db,
  userId: string,
  input: {
    opportunityId: string;
    status: DeclarableStatus;
    amountCents?: number | null | undefined;
    proof?: ProofInput | null | undefined;
  },
): Promise<DeclareResult> {
  let proofPath: string | null = null;
  if (input.status === "refund_received") {
    if (!input.proof) return "proof_required";
    if (
      !/^[a-f0-9]{64}$/.test(input.proof.hash) ||
      !proofFileOk(input.proof.mime, input.proof.size)
    )
      return "proof_invalid";
    proofPath = proofStoragePath(userId, input.opportunityId, input.proof.hash, input.proof.mime);
    const { data: file, error } = await admin.storage.from("proofs").download(proofPath);
    if (error || !file) return "proof_invalid";
    const bytes = await file.arrayBuffer();
    if (bytes.byteLength !== input.proof.size || (await sha256Hex(bytes)) !== input.proof.hash)
      return "proof_invalid";
  }
  const { data, error } = await admin.rpc("v1_declare_refund", {
    p_user: userId,
    p_opportunity: input.opportunityId,
    p_status: input.status,
    p_amount_cents: input.status === "refund_received" ? (input.amountCents ?? null) : null,
    p_proof_path: proofPath,
  });
  if (error || !(DECLARE_RESULTS as readonly unknown[]).includes(data))
    throw new Error("declaration_failed");
  // Le rappel « Avez-vous obtenu votre remboursement ? » n'a plus lieu d'être une fois la suite déclarée.
  if (data === "saved" && input.status !== "claim_in_progress")
    await admin
      .from("notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("user_id", userId)
      .eq("opportunity_id", input.opportunityId)
      .eq("kind", "refund_reminder")
      .is("read_at", null);
  return data as DeclareResult;
}

export async function walletTotals(admin: V1Db, userId: string) {
  const { data, error } = await admin.rpc("v1_wallet", { p_user: userId });
  if (error) throw new Error("wallet_unreadable");
  return parseWallet(data);
}
