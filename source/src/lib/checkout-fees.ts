// Frais de caisse : règle universelle (toute enseigne, tout pays). Ces lignes restent dans le ticket pour sa cohérence comptable,
// mais ne sont ni identifiées ni surveillées et ne coûtent aucune requête. Un sac vendu comme marchandise n'est jamais un frais.
export type CheckoutFee = { kind: "bag" | "delivery" | "service" | "deposit" | "tax" };
const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const FEE = "(?:frais|fees?|charges?|surcharge|supplement|gebuhr|cargo|costo|cout|tarif)";
const BAG = "(?:sacs?|bags?|bolsas?|tuten?|tragetaschen?|sachets?|buste?|sacchett[oi]|tasjes?)";
// Seuls ces qualificatifs laissent un sac parmi les frais : « sac à dos », « sac poubelle », « sac à main » restent des produits.
const BAG_Q = "(?:(?:de|d|a|en|per|di|para) )?(?:caisse|plastique|papier|reutilisables?|epicerie|emplettes|provisions|magasinage|checkout|plastic|paper|reusable|shopping|grocery|carrier|carry ?out|plastico|papel|compra|plastik|einkaufs|frais|fees?|charges?|taxe?|eco)";
const DELIVERY = "(?:livraison|expedition|delivery|shipping|envio|versand|lieferung|liefergebuhr|consegna|spedizione|port)";
const SERVICE = "(?:service|servicio|preparation|manutention|handling|ramassage|pick ?up|cueillette|convenience|emballage|packaging|packing|bagging|commande|order)";
const RULES: [CheckoutFee["kind"], RegExp][] = [
  ["bag", new RegExp(`^(?:${BAG_Q} )*${BAG}(?: ${BAG_Q})*(?: \\d{1,2} ?c)?$`)],
  ["deposit", /\b(?:consignes?|deposit|pfand|crv|eco ?frais|eco ?fee|env(?:ironmental)? (?:handling )?fee|recycling fee|frais de recyclage|bottle dep\w*)\b/],
  ["delivery", new RegExp(`\\b${FEE}\\b.*\\b${DELIVERY}\\b|\\b${DELIVERY}\\b.*\\b${FEE}\\b|^${DELIVERY}$|^liefergebuhr$`)],
  ["service", new RegExp(`\\b${FEE}\\b.*\\b${SERVICE}\\b|\\b${SERVICE}\\b.*\\b${FEE}\\b|^(?:pourboire|tip|gratuity|propina|trinkgeld)$`)],
  ["tax", /^(?:tps|tvq|tvh|gst|hst|pst|qst|vat|tva|iva|mwst|sales tax|taxes?)(?: .*)?$/],
];
/** Frais de caisse reconnu sur le libellé imprimé d'une ligne, sinon null. */
export function checkoutFee(description: string | null | undefined): CheckoutFee | null {
  const d = fold(description ?? "");
  if (!d) return null;
  for (const [kind, re] of RULES) if (re.test(d)) return { kind };
  return null;
}
/** Nature de ligne enregistrée : un frais de caisse lu comme produit devient « fee ». */
export const FEE_LINE_KIND = "fee";
export const storedLineKind = (kind: string, description: string) => (kind === "product" && checkoutFee(description) ? FEE_LINE_KIND : kind);
