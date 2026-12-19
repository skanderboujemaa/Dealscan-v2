export const MAX_RECEIPT_BYTES = 15 * 1024 * 1024;
export const ACCEPTED_RECEIPT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "application/pdf",
] as const;

/** Stable codes so the UI can translate; `reason` stays the French text for logs/back-compat. */
export type ReceiptFileIssue = "unsupported" | "empty" | "tooLarge" | "notFound" | "sizeMismatch" | "hashMismatch";
export type ReceiptFileCheck = { ok: true } | { ok: false; code: ReceiptFileIssue; reason: string };

export function checkReceiptFile(type: string, size: number): ReceiptFileCheck {
  if (!(ACCEPTED_RECEIPT_TYPES as readonly string[]).includes(type)) {
    return { ok: false, code: "unsupported", reason: "Format non pris en charge. Utilisez JPEG, PNG, HEIC ou PDF." };
  }
  if (size <= 0) return { ok: false, code: "empty", reason: "Le fichier est vide." };
  if (size > MAX_RECEIPT_BYTES) return { ok: false, code: "tooLarge", reason: "Le fichier dépasse 15 Mo." };
  return { ok: true };
}

export function extensionFor(type: string): string {
  if (type === "application/pdf") return "pdf";
  if (type === "image/png") return "png";
  if (type === "image/webp") return "webp";
  if (type === "image/heic" || type === "image/heif") return "heic";
  return "jpg";
}

/** SHA-256 fingerprint used for exact duplicate detection. */
export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function receiptStoragePath(userId: string, hash: string, type: string): string {
  return `${userId}/${hash}.${extensionFor(type)}`;
}

export const RECEIPT_STATUS_LABELS: Record<string, string> = {
  pending_analysis: "En attente d'analyse",
  analyzing: "Analyse en cours",
  monitoring: "Surveillance active",
  action_required: "Doublon à confirmer",
  needs_review: "Lecture à vérifier",
  completed: "Lecture terminée",
  duplicate: "Doublon détecté",
  monitoring_ended: "Surveillance terminée",
  failed: "Lecture impossible",
};
