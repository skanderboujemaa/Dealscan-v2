// Adaptateur « Apify → bestbuy.ca » derrière l'interface PriceProvider. HTTP direct (aucun SDK, lock inchangé).
// FERMÉ par défaut : DEALSCAN_PRICE_PROVIDER_ENABLED=true + APIFY_TOKEN + acteur autorisé sont tous requis,
// et la base doit aussi avoir ouvert le budget. Aucun appel réel sans l'accord écrit du propriétaire.
//
// À VÉRIFIER AU PREMIER ESSAI (non vérifié : apify.com inaccessible depuis l'environnement de développement) :
// - le nom du champ d'entrée de l'acteur pour une liste de SKU (ACTORS[...].buildInput) ;
// - les noms des champs de sortie (ACTORS[...].mapItem) ;
// - la prise en compte des paramètres de run maxItems / maxTotalChargeUsd.
import {
  isSku,
  moneyToCents,
  PriceProviderError,
  type OnlinePriceReading,
  type PriceProvider,
  type ProviderRun,
  type RejectedItem,
} from "./price-provider";

export const APIFY_API = "https://api.apify.com/v2";
export const APIFY_PROVIDER_KEY = "apify_bestbuy_ca";
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;
type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Loose) : null;
const first = (o: Loose, keys: string[]) => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== "") return o[k];
  return undefined;
};
const bool = (v: unknown) => (typeof v === "boolean" ? v : null);

export type ActorProfile = {
  id: string;
  /** Prix annoncé (non vérifié) en cents par résultat ; l'estimation ajoute une marge et un coût fixe par passage. */
  listCentsPerResult: number;
  buildInput(skus: readonly string[]): Record<string, unknown>;
  mapItem(item: Loose): {
    sku: string | null;
    reading?: Omit<OnlinePriceReading, "kind" | "source" | "observedAt" | "currency"> & {
      url: string | null;
    };
    reason?: string;
  };
};

/** Lecture commune et prudente d'un article ; toute incohérence → rejet (jamais de supposition). */
function mapCommon(item: Loose): ReturnType<ActorProfile["mapItem"]> {
  const rawSku = first(item, ["sku", "SKU", "skuId", "productSku"]);
  const sku =
    typeof rawSku === "number" ? String(rawSku) : typeof rawSku === "string" ? rawSku.trim() : null;
  if (!isSku(sku)) return { sku: null, reason: "missing_sku" };
  if (first(item, ["error", "errorMessage"]) !== undefined)
    return { sku, reason: "provider_item_error" };
  const url = typeof item["url"] === "string" ? item["url"] : null;
  if (url && !/^https:\/\/(www\.)?bestbuy\.ca\//.test(url))
    return { sku, reason: "not_bestbuy_ca" };
  const currency = first(item, ["currency", "priceCurrency"]);
  if (currency !== undefined && currency !== "CAD") return { sku, reason: "currency_not_cad" };
  if (currency === undefined && !url) return { sku, reason: "market_unconfirmed" };
  const price = moneyToCents(first(item, ["salePrice", "currentPrice", "price"]));
  if (price == null) return { sku, reason: "missing_price" };
  const regularRaw = first(item, ["regularPrice", "listPrice", "wasPrice"]);
  const regular = regularRaw === undefined ? null : moneyToCents(regularRaw);
  if (regularRaw !== undefined && regular == null) return { sku, reason: "invalid_regular_price" };
  if (regular != null && regular < price) return { sku, reason: "inconsistent_prices" };
  const seller = first(item, ["sellerName", "soldBy", "seller"]);
  const sellerName =
    typeof seller === "string"
      ? seller
      : typeof obj(seller)?.["name"] === "string"
        ? (obj(seller)!["name"] as string)
        : null;
  const soldByMerchant =
    bool(item["isSoldByBestBuy"]) ??
    (sellerName == null ? null : /^best ?buy( canada)?$/i.test(sellerName.trim()));
  const available = bool(first(item, ["isAvailable", "availableOnline", "inStock"]));
  const province = first(item, ["province", "region"]);
  return {
    sku,
    reading: {
      sku,
      priceCents: price,
      regularPriceCents: regular,
      province: typeof province === "string" && /^[A-Z]{2}$/.test(province) ? province : null,
      soldByMerchant,
      available,
      url,
    },
  };
}

/** Acteurs candidats (voir docs/PRICE_PROVIDER.md). Seuls ceux-ci peuvent être choisis via DEALSCAN_APIFY_ACTOR. */
export const ACTORS: Record<string, ActorProfile> = {
  "yugenox~bestbuy-canada-scraper": {
    id: "yugenox~bestbuy-canada-scraper",
    listCentsPerResult: 0.15,
    buildInput: (skus) => ({ skus: [...skus] }),
    mapItem: mapCommon,
  },
  "loudtzu~bestbuy-ca-product-search": {
    id: "loudtzu~bestbuy-ca-product-search",
    listCentsPerResult: 0.051,
    buildInput: (skus) => ({ skus: [...skus] }),
    mapItem: mapCommon,
  },
  "zaiqltd~best-buy-canada-scraper": {
    id: "zaiqltd~best-buy-canada-scraper",
    listCentsPerResult: 0.1,
    buildInput: (skus) => ({ skus: [...skus] }),
    mapItem: mapCommon,
  },
};
export const DEFAULT_ACTOR = "yugenox~bestbuy-canada-scraper";

/** Estimation volontairement haute : 5 ¢ fixes par passage + 1 ¢ par produit (≥ 6 fois le tarif annoncé). */
export const estimateRunCents = (skuCount: number) => (skuCount <= 0 ? 0 : 5 + skuCount);

export function apifyConfig(env: Record<string, string | undefined>) {
  if (env["DEALSCAN_PRICE_PROVIDER_ENABLED"] !== "true")
    throw new PriceProviderError(
      "disabled",
      "Relevé de prix fermé : DEALSCAN_PRICE_PROVIDER_ENABLED n'est pas « true ».",
    );
  const token = env["APIFY_TOKEN"]?.trim() ?? "";
  if (!token)
    throw new PriceProviderError(
      "missing_token",
      "Relevé de prix non configuré : APIFY_TOKEN est vide.",
    );
  const actorId = env["DEALSCAN_APIFY_ACTOR"]?.trim() || DEFAULT_ACTOR;
  const actor = ACTORS[actorId];
  if (!actor)
    throw new PriceProviderError(
      "rejected",
      "Acteur Apify non autorisé : vérifier DEALSCAN_APIFY_ACTOR.",
    );
  return { token, actor };
}

function errorFromStatus(status: number): PriceProviderError {
  if (status === 402)
    return new PriceProviderError("payment", "Apify : crédit ou plafond d'usage atteint.");
  if (status === 401 || status === 403)
    return new PriceProviderError("rejected", "Apify : jeton refusé.");
  if (status === 429) return new PriceProviderError("rate_limit", "Apify : trop de requêtes.");
  if (status >= 500) return new PriceProviderError("server", `Apify : erreur serveur ${status}.`);
  return new PriceProviderError("rejected", `Apify : requête refusée (${status}).`);
}

export function apifyBestBuyProvider(
  env: Record<string, string | undefined>,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  opts: { pollMs?: number; maxPolls?: number; now?: () => Date } = {},
): PriceProvider {
  const { token, actor } = apifyConfig(env);
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const now = opts.now ?? (() => new Date());
  const call = async (url: string, init: { method: string; body?: string }) => {
    let r: Awaited<ReturnType<FetchLike>>;
    try {
      r = await fetchImpl(url, { ...init, headers, signal: AbortSignal.timeout(70_000) });
    } catch (e) {
      throw new PriceProviderError(
        e instanceof Error && e.name === "TimeoutError" ? "timeout" : "network",
        "Apify injoignable.",
      );
    }
    if (!r.ok) throw errorFromStatus(r.status);
    return obj(await r.json());
  };
  return {
    key: APIFY_PROVIDER_KEY,
    merchantDomain: "bestbuy.ca",
    estimateCents: estimateRunCents,
    async read(skus, maxChargeCents): Promise<ProviderRun> {
      const wanted = [...new Set(skus)].filter(isSku);
      if (!wanted.length) return { readings: [], rejected: [], reportedCostCents: 0, runId: null };
      if (!(maxChargeCents > 0))
        throw new PriceProviderError("rejected", "Plafond de passage nul.");
      const qs = new URLSearchParams({
        waitForFinish: "60",
        maxItems: String(wanted.length),
        maxTotalChargeUsd: (maxChargeCents / 100).toFixed(2),
      });
      let run = obj(
        (
          await call(`${APIFY_API}/acts/${actor.id}/runs?${qs}`, {
            method: "POST",
            body: JSON.stringify(actor.buildInput(wanted)),
          })
        )?.["data"],
      );
      for (
        let i = 0;
        run && ["READY", "RUNNING"].includes(String(run["status"])) && i < (opts.maxPolls ?? 3);
        i++
      ) {
        if (opts.pollMs) await new Promise((r) => setTimeout(r, opts.pollMs));
        run = obj(
          (
            await call(`${APIFY_API}/actor-runs/${String(run["id"])}?waitForFinish=60`, {
              method: "GET",
            })
          )?.["data"],
        );
      }
      if (!run || typeof run["id"] !== "string")
        throw new PriceProviderError("invalid_response", "Apify : réponse de lancement illisible.");
      const runId = run["id"];
      const usage =
        typeof run["usageTotalUsd"] === "number" && Number.isFinite(run["usageTotalUsd"])
          ? Math.ceil(run["usageTotalUsd"] * 100)
          : null;
      if (run["status"] !== "SUCCEEDED")
        throw Object.assign(
          new PriceProviderError(
            "server",
            `Apify : passage non terminé (${String(run["status"])}).`,
          ),
          { runId, reportedCostCents: usage },
        );
      const datasetId = run["defaultDatasetId"];
      if (typeof datasetId !== "string" || !/^[A-Za-z0-9]{1,40}$/.test(datasetId))
        throw new PriceProviderError("invalid_response", "Apify : jeu de données absent.");
      let items: unknown;
      try {
        const r = await fetchImpl(
          `${APIFY_API}/datasets/${datasetId}/items?clean=true&format=json`,
          { method: "GET", headers, signal: AbortSignal.timeout(30_000) },
        );
        if (!r.ok) throw errorFromStatus(r.status);
        items = await r.json();
      } catch (e) {
        if (e instanceof PriceProviderError) throw e;
        throw new PriceProviderError("network", "Apify : jeu de données injoignable.");
      }
      if (!Array.isArray(items))
        throw new PriceProviderError("invalid_response", "Apify : jeu de données illisible.");
      const observedAt = now().toISOString();
      const readings: OnlinePriceReading[] = [];
      const rejected: RejectedItem[] = [];
      const seen = new Set<string>();
      for (const raw of items) {
        const item = obj(raw);
        if (!item) {
          rejected.push({ sku: null, reason: "invalid_item" });
          continue;
        }
        const m = actor.mapItem(item);
        if (!m.reading) {
          rejected.push({ sku: m.sku, reason: m.reason ?? "unrecognized_output" });
          continue;
        }
        // Jamais d'appariement approximatif : le SKU doit être exactement un SKU demandé, une seule fois.
        if (!wanted.includes(m.reading.sku)) {
          rejected.push({ sku: m.reading.sku, reason: "sku_not_requested" });
          continue;
        }
        if (seen.has(m.reading.sku)) {
          rejected.push({ sku: m.reading.sku, reason: "duplicate_sku" });
          continue;
        }
        seen.add(m.reading.sku);
        const { url, ...rest } = m.reading;
        readings.push({
          kind: "online_price_observed",
          currency: "CAD",
          observedAt,
          ...rest,
          source: { provider: APIFY_PROVIDER_KEY, actor: actor.id, runId, url },
        });
      }
      for (const sku of wanted)
        if (!seen.has(sku) && !rejected.some((r) => r.sku === sku))
          rejected.push({ sku, reason: "no_result" });
      return { readings, rejected, reportedCostCents: usage, runId };
    },
  };
}
