// Traduction d'AFFICHAGE des phrases de politique (conditions, exclusions) importées de CA V4, rédigées en français.
// Le fichier DealScan_CA_V4.json n'est jamais modifié. Une phrase sans traduction sûre reste affichée telle quelle
// (en français) et figure dans POLICY_TEXT_UNTRANSLATED : on ne l'invente pas.
import type { Locale } from "../i18n";

export const POLICY_TEXT_EN: Readonly<Record<string, string>> = {
  "Même produit": "Same product",
  Reçu: "Receipt",
  "Concurrent autorisé canadien": "Authorized Canadian competitor",
  "Prix disponible dans la province": "Price available in the province",
  "Vendu et expédié par Best Buy": "Sold and shipped by Best Buy",
  Marketplace: "Marketplace",
  Liquidation: "Clearance",
  "Boîte ouverte": "Open box",
  Reconditionné: "Refurbished",
  Coupons: "Coupons",
  "Offres membres et événements spéciaux selon conditions":
    "Member offers and special events, subject to conditions",
};

/** Nom propre dont l'équivalent anglais officiel n'est pas confirmé : affiché en français. */
export const POLICY_TEXT_UNTRANSLATED = ["Best Buy Affaires"] as const;

export function policyText(locale: Locale, phrase: string): string {
  if (locale !== "en") return phrase;
  return POLICY_TEXT_EN[phrase.trim()] ?? phrase;
}
