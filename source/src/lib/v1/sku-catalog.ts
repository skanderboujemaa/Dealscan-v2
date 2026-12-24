// Point d'extension « vérification du SKU contre un catalogue » : interface + implémentation VIDE.
// Aucun catalogue réel, aucun appel. Un SKU n'est jamais rejeté ni corrigé par cette implémentation.
// Un vrai catalogue demandera un nouveau code de contrôle (nouvelle migration numérotée) avant de signaler quoi que ce soit.

export type SkuCatalogVerdict = "known" | "unknown_sku" | "not_checked";

export interface SkuCatalog {
  readonly key: string;
  verify(merchantName: string | null, sku: string): Promise<SkuCatalogVerdict>;
}

/** Implémentation vide : rien n'est vérifié (« not_checked »), donc rien n'est signalé. */
export const NO_SKU_CATALOG: SkuCatalog = {
  key: "none",
  verify: async () => "not_checked",
};

/** Résumé pour le banc d'essai et les journaux : combien de SKU auraient été vérifiés. */
export async function verifySkus(
  catalog: SkuCatalog,
  merchantName: string | null,
  skus: readonly string[],
): Promise<Record<SkuCatalogVerdict, number>> {
  const out: Record<SkuCatalogVerdict, number> = { known: 0, unknown_sku: 0, not_checked: 0 };
  for (const s of skus) out[await catalog.verify(merchantName, s)]++;
  return out;
}
