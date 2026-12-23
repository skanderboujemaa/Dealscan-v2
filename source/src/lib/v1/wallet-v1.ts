// Wallet V1 : règles pures. Les montants viennent du serveur (v1_wallet) ; « reçu » = déclaré par le client.
import { extensionFor } from "../receipt-file";

// Remboursement en magasin uniquement : le client déclare un remboursement obtenu (avec preuve) ou un refus.
// « claim_in_progress » (ancienne « demande faite ») n'est plus déclarable ; les lignes existantes restent lisibles.
export const DECLARABLE_STATUSES = ["refund_received", "rejected"] as const;
/** Opportunité encore ouverte : baisse possible, à confirmer en magasin (anciennes demandes faites comprises). */
export const POSSIBLE_STATUSES = ["to_confirm", "eligible", "claim_in_progress"] as const;
export const isPossible = (status: string) =>
  (POSSIBLE_STATUSES as readonly string[]).includes(status);
export type DeclarableStatus = (typeof DECLARABLE_STATUSES)[number];
/** Statuts d'où le client peut déclarer quelque chose (jamais depuis « expiré » ou « non admissible »). */
export const OPEN_STATUSES = [
  "to_confirm",
  "eligible",
  "claim_in_progress",
  "refund_received",
  "rejected",
] as const;
export const canDeclare = (status: string) => (OPEN_STATUSES as readonly string[]).includes(status);

export const DECLARE_RESULTS = [
  "saved",
  "unchanged",
  "unknown_opportunity",
  "not_allowed",
  "invalid_status",
  "amount_invalid",
  "amount_too_high",
  "proof_required",
  "proof_invalid",
] as const;
export type DeclareResult = (typeof DECLARE_RESULTS)[number];

/** Chemin de la preuve, choisi par le serveur : dossier du client, puis de l'opportunité. */
export const proofStoragePath = (
  userId: string,
  opportunityId: string,
  hash: string,
  mime: string,
) => `${userId}/${opportunityId}/${hash}.${extensionFor(mime)}`;

export type V1WalletTotals = {
  toConfirmCents: number;
  eligibleCents: number;
  claimInProgressCents: number;
  receivedCents: number;
  potentialCents: number;
  withdrawableCents: 0;
  declaredOnly: true;
};

const cents = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0);

/** Lecture prudente de la réponse de v1_wallet : rien de retirable, « reçu » toujours déclaré. */
export function parseWallet(raw: unknown): V1WalletTotals {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const toConfirm = cents(r["toConfirmCents"]);
  const eligible = cents(r["eligibleCents"]);
  const inProgress = cents(r["claimInProgressCents"]);
  return {
    toConfirmCents: toConfirm,
    eligibleCents: eligible,
    claimInProgressCents: inProgress,
    receivedCents: cents(r["receivedCents"]),
    potentialCents: toConfirm + eligible + inProgress,
    withdrawableCents: 0,
    declaredOnly: true,
  };
}
