/** Selection serveur uniquement. Le catalogue Responses exporté fait foi pour ce pilote. */
export const RECEIPT_OCR_MODELS = [
  "openai/gpt-6-astra",
  "openai/gpt-5.6-luna",
  "openai/gpt-5.4-mini",
] as const;
export type ReceiptOcrModel = typeof RECEIPT_OCR_MODELS[number];

export function selectReceiptOcrModel(value: string | undefined): ReceiptOcrModel {
  if (value === undefined || value === "") return RECEIPT_OCR_MODELS[0];
  const model = RECEIPT_OCR_MODELS.find((candidate) => candidate === value);
  if (!model) throw new Error("Configuration OCR non autorisée : vérifier DEALSCAN_RECEIPT_OCR_MODEL.");
  return model;
}
