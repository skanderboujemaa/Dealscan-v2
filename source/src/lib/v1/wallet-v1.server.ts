// Déclaration du client (demande faite, refus, remboursement obtenu avec preuve), Wallet et Accueil V1.
// Le serveur revérifie la preuve (taille, empreinte) ; la base écrit tout ou rien (v1_declare_refund).
import { checkReceiptFile, sha256Hex } from "../receipt-file";
import { isV1ReceiptType } from "./receipt-v1";
import type { V1Db } from "./receipts-v1.server";
import {
  DECLARABLE_STATUSES,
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
  // Le serveur ne fait confiance à aucun statut venu du navigateur.
  if (!(DECLARABLE_STATUSES as readonly string[]).includes(input.status)) return "invalid_status";
  let proofPath: string | null = null;
  // Preuve facultative (0008). Si elle est fournie, le serveur la revérifie (type, taille, empreinte).
  if (input.status === "refund_received" && input.proof) {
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
  if (data === "saved")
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

export const REMINDER_ANSWERS = ["yes", "refused", "not_yet"] as const;
export type ReminderAnswer = (typeof REMINDER_ANSWERS)[number];
const ANSWER_RESULTS = ["saved", "unknown_reminder", "already_answered", "invalid_answer"] as const;

/** Réponse du client au rappel « Êtes-vous allé en magasin ? ». « Oui, remboursé » n'enregistre rien d'autre :
 * le client déclare ensuite le montant et la preuve lui-même. « Le magasin a refusé » est sa déclaration de refus.
 * « Pas encore » permet un seul rappel de plus, 3 jours plus tard (0007). */
export async function answerReminder(
  admin: V1Db,
  userId: string,
  input: { notificationId: string; answer: ReminderAnswer },
) {
  if (!(REMINDER_ANSWERS as readonly string[]).includes(input.answer))
    return { status: "invalid_answer" as const };
  const { data, error } = await admin.rpc("v1_answer_reminder", {
    p_user: userId,
    p_notification: input.notificationId,
    p_answer: input.answer,
  });
  if (error || !(ANSWER_RESULTS as readonly unknown[]).includes(data))
    throw new Error("answer_failed");
  const status = data as (typeof ANSWER_RESULTS)[number];
  if (status !== "saved" || input.answer !== "refused") return { status };
  const { data: row, error: rErr } = await admin
    .from("notifications")
    .select("opportunity_id")
    .eq("id", input.notificationId)
    .eq("user_id", userId)
    .maybeSingle();
  const opportunityId = (row as { opportunity_id: string | null } | null)?.opportunity_id;
  if (rErr || !opportunityId) throw new Error("answer_failed");
  return {
    status,
    declared: await declareRefund(admin, userId, { opportunityId, status: "rejected" }),
  };
}
