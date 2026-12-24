// Règles de lecture par enseigne, lues depuis un fichier de configuration à part (data/store-rules/store-rules.json).
// DealScan_CA_V4.json n'est jamais modifié. Règle absente ou null = inconnue = NON contrôlée (aucune supposition).
import { z } from "zod";
import raw from "../../../data/store-rules/store-rules.json";

export const DATE_POSITIONS = ["header", "footer", "near_total", "near_store_number"] as const;

const ruleSchema = z.strictObject({
  skuPattern: z.string().min(1).max(100).nullable(),
  skuPatternConfirmed: z.boolean(),
  datePosition: z.enum(DATE_POSITIONS).nullable(),
  datePositionConfirmed: z.boolean(),
  note: z.string().max(400).optional(),
});
export const storeRulesSchema = z.strictObject({
  _about: z.string(),
  datePositions: z.array(z.enum(DATE_POSITIONS)),
  stores: z.record(z.string().min(1), ruleSchema),
});
export type StoreRule = z.infer<typeof ruleSchema>;

/** Fichier invalide = erreur immédiate (jamais de règle à moitié lue). */
export const STORE_RULES: Readonly<Record<string, StoreRule>> = storeRulesSchema.parse(raw).stores;

/** Format de SKU connu d'une enseigne (sinon null : chiffres seulement, aucune autre supposition). */
export function skuFormatOf(
  merchantName: string | null,
): { pattern: RegExp; confirmed: boolean } | null {
  const r = merchantName ? STORE_RULES[merchantName] : undefined;
  if (!r?.skuPattern) return null;
  return { pattern: new RegExp(r.skuPattern), confirmed: r.skuPatternConfirmed };
}

/** Emplacement de la date (indice pour la lecture et pour l'admin), ou null si inconnu. */
export const datePositionOf = (merchantName: string | null) =>
  (merchantName ? STORE_RULES[merchantName]?.datePosition : null) ?? null;
