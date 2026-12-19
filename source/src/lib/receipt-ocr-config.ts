/** Sélection serveur uniquement : modèles Claude (API Anthropic) autorisés pour la lecture des tickets.
 * Décision du propriétaire (19 déc. 2026) : modèle intermédiaire Sonnet par défaut, Opus exclu (coût). */
export const RECEIPT_OCR_MODELS = ["claude-sonnet-5-5", "claude-haiku-5-5"] as const;
export type ReceiptOcrModel = (typeof RECEIPT_OCR_MODELS)[number];

/** Vide = premier modèle de la liste. Toute autre valeur inconnue est refusée (aucune supposition). */
export function selectReceiptOcrModel(value: string | undefined): ReceiptOcrModel {
  if (value === undefined || value === "") return RECEIPT_OCR_MODELS[0];
  const model = RECEIPT_OCR_MODELS.find((candidate) => candidate === value);
  if (!model)
    throw new Error("Configuration OCR non autorisée : vérifier DEALSCAN_RECEIPT_OCR_MODEL.");
  return model;
}
