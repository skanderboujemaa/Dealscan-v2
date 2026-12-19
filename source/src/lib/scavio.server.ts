// Adaptateur Scavio (walmart.ca) derrière OfferProvider : source prioritaire des prix localisés du pilote Walmart Canada.
// Même pilote isolé que BlueCart (une requête par exécution, lignes réservées avant l'appel), plafonné en crédits.
// Droits commerciaux non confirmés : rien n'est écrit dans products, product_aliases, price_observations ni le Wallet.
import type { Offer, OfferCandidate, OfferProvider } from "./search-provider";
import { BLUECART_KEY, SCAVIO_KEY, type PilotProfile } from "./bluecart.server";

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);
const fold = (v: string) => v.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const bare = (v: string) => v.replace(/\D/g, "").replace(/^0+/, "");

/** Désignation commerciale tirée du titre d'une page qui cite le code-barres : simple hypothèse de recherche, jamais une preuve. */
export function hintFromTitle(title: string) {
  const parts = title.replace(/\s*(\.\.\.|…)\s*$/, "").replace(/\b\d{8,14}\b/g, " ").replace(/\b(upc|ean|gtin|barcode|code[- ]barres?|lookup)\b/gi, " ").split(/\s+[|\-–—:·]\s+|\s{2,}/)
    .map((s) => s.replace(/\s+/g, " ").replace(/^[\s\-–—:|]+|[\s\-–—:|]+$/g, "")).filter((s) => s.split(" ").filter((w) => /[a-zà-ÿ]{2,}/i.test(w)).length >= 2);
  return parts.sort((a, b) => b.length - a.length)[0]?.slice(0, 80) ?? null;
}

/** Recherche et fiche Walmart : domain ca ; la fiche exige le magasin et le code postal, et renvoie le magasin réellement servi dans data.location.
 * Coût : 1 crédit par recherche (Walmart non localisée, Google), 2 crédits par fiche localisée. */
export function scavioProvider(env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch): OfferProvider {
  const call = async (path: string, body: Record<string, unknown>) => {
    const t0 = Date.now();
    let r: Response;
    try {
      r = await fetchImpl(`https://api.scavio.dev${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env["SCAVIO_API_KEY"] ?? ""}` },
        body: JSON.stringify(body), signal: AbortSignal.timeout(100_000) });
    } catch { throw new Error("Scavio injoignable ou délai dépassé"); }
    if (!r.ok) throw new Error(`Scavio HTTP ${r.status}`);
    const json = (await r.json()) as Record<string, any>;
    return { json, ms: Date.now() - t0, credits: num(json["credits_used"]) ?? 1 };
  };
  return {
    key: SCAVIO_KEY, merchantDomain: "walmart.ca",
    async balance() {
      const r = await fetchImpl("https://api.scavio.dev/api/v1/usage", { headers: { Authorization: `Bearer ${env["SCAVIO_API_KEY"] ?? ""}` }, signal: AbortSignal.timeout(8000) });
      return r.ok ? num(((await r.json()) as Record<string, unknown>)["credit_balance"]) : null;
    },
    async searchProducts(term) {
      const { json, ms, credits } = await call("/api/v1/walmart/search", { query: term, domain: "ca" });
      const candidates: OfferCandidate[] = ((json["data"]?.products ?? []) as any[]).map((p) => ({ itemId: str(p?.id) ?? str(p?.item_id) ?? "", productId: null, title: str(p?.title) ?? "", price: num(p?.price) }))
        .filter((c) => c.itemId).slice(0, 40);
      return { candidates, credits, ms };
    },
    async webSearch(code, label) {
      const { json, ms, credits } = await call("/api/v2/google", { query: code, gl: "ca", hl: "en" });
      // Google renvoie surtout des liens de redirection : l'adresse réelle n'apparaît souvent que dans le titre ou le texte du résultat.
      const results = ((json["data"]?.organic_results ?? json["organic_results"] ?? json["data"]?.organic ?? []) as any[]).slice(0, 10).map((r) => ({
        title: str(r?.title) ?? "", url: str(r?.link) ?? str(r?.url) ?? "", text: [r?.snippet, r?.description, r?.content, r?.displayed_link, r?.site_url].map(str).filter(Boolean).join(" ") }));
      // Destination réelle des redirections Google, lue sans frais dans l'en-tête de redirection.
      await Promise.allSettled(results.map(async (r) => {
        if (!/google\.[a-z.]+\/goto\?/.test(r.url)) return;
        const res = await fetchImpl(r.url, { redirect: "manual", signal: AbortSignal.timeout(6000) });
        const to = res.headers.get("location");
        if (to && /^https?:\/\//.test(to)) r.url = to;
      }));
      const all = (r: { title: string; url: string; text: string }) => `${r.title} ${r.text} ${r.url}`;
      const cites = (r: { title: string; url: string; text: string }) => all(r).replace(/[\s-]/g, "").includes(bare(code));
      // À défaut du code, un titre est retenu s'il recoupe le libellé imprimé sur le ticket (mot ou nombre d'au moins trois caractères).
      const tokens = fold(label ?? "").split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
      const corroborates = (r: { title: string }) => { const w = fold(r.title).split(/[^a-z0-9]+/); return tokens.some((t) => w.includes(t)); };
      const seen = new Set<string>();
      // Une fiche de l'enseigne n'est retenue que si le résultat cite le code-barres : sur une requête numérique, Google renvoie aussi des fiches sans rapport.
      const candidates: OfferCandidate[] = results.filter(cites).flatMap((r) => {
        const id = /walmart\.ca\/(?:[^\s"]*\/)?ip\/(?:[^/?#\s]+\/)?(?=[A-Za-z0-9]*\d)([A-Za-z0-9]{6,})(?![\w.-])/.exec(all(r))?.[1];
        if (!id || seen.has(id)) return [];
        seen.add(id);
        return [{ itemId: id, productId: null, title: r.title, price: null }];
      });
      const hints = [...new Set(results.filter((r) => cites(r) || corroborates(r)).map((r) => hintFromTitle(r.title)).filter((v): v is string => !!v))].slice(0, 2);
      return { candidates, hints, credits, ms, evidence: results.map((r) => ({ title: r.title.slice(0, 160), url: r.url.slice(0, 300), text: r.text.slice(0, 200), cites_code: cites(r) })) };
    },
    async getProduct(itemId, opts) {
      if (!opts?.storeId || !opts.postalCode) throw new Error("Scavio : magasin et code postal requis pour walmart.ca");
      const { json, ms, credits } = await call("/api/v1/walmart/product", { product_id: itemId, domain: "ca", store_id: opts.storeId, delivery_zip: opts.postalCode });
      const d = json["data"] as Record<string, any> | undefined;
      const loc = (d?.["location"] ?? {}) as Record<string, any>;
      const price = num(d?.["price"]); const was = num(d?.["price_strikethrough"]);
      const offer: Offer | null = d && (d["id"] != null || d["title"] != null) ? {
        itemId: str(d["id"]) ?? itemId, productId: str(d["sku"]), upc: str(d["gtin"]), title: str(d["title"]), brand: str(d["brand"]),
        price, wasPrice: was, promotion: price != null && was != null && was > price ? "Prix réduit" : null,
        inStock: typeof d["out_of_stock"] === "boolean" ? !d["out_of_stock"] : d["availability_status"] === "IN_STOCK" ? true : null,
        seller: str(d["seller_name"]), currency: str(d["currency"]), channel: "online",
        returnedStore: str(loc["store_id"]) ?? str(loc["storeId"]) ?? str(loc["id"]), returnedLocation: str(loc["city"]) ?? str(loc["store_name"]) ?? str(loc["name"]),
      } : null;
      // Champs bruts conservés : localisation réellement retournée, vendeur, disponibilité et modes de retrait.
      return { offer, credits, ms, raw: { billing_credits_known: num(json["credits_used"]) !== null, location: d?.["location"] ?? null, fulfillment: d?.["fulfillment"] ?? null, sku: d?.["sku"] ?? null, seller_name: d?.["seller_name"] ?? null,
        is_marketplace_seller: d?.["is_marketplace_seller"] ?? null, availability_status: d?.["availability_status"] ?? null, price_strikethrough: was, currency: d?.["currency"] ?? null } };
    },
  };
}

/** Plafonds par défaut : 20 crédits au total (engine_controls.scavio_budget.details.max_credits), réglables sans code. */
export const SCAVIO_PROFILE: PilotProfile = {
  key: SCAVIO_KEY, budgetKey: "scavio_budget", envKey: "SCAVIO_API_KEY", maxRequests: 20, dailyMax: 20, maxCredits: 20,
  provider: (env) => scavioProvider(env), localized: true, webFirst: true, seedFrom: [BLUECART_KEY], cost: (kind) => (kind === "product" ? 2 : 1),
};
