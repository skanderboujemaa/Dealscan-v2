import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { ONLINE_PRICE_SOURCES, onlinePricesFor, receiptStores } from "./bluecart.server";
import { nextCollectionAt } from "./online-price";
import { refreshWindowStart } from "./search-provider";
import { isIdentified, monitorStatus, priceFacts, type Monitor } from "./watch-status";

type Admin = SupabaseClient<Database>;
export type WatchFacts = { id: string; receiptId: string; status: string; watchUntil: string; gtin: string | null; paid: number | null; identified?: boolean; verifiedSource?: boolean };

/** Solde réel connu de chaque source de prix (relevé auprès du fournisseur par le moteur), lecture seule. */
export async function sourceFunding(admin: Admin) {
  const keys = Object.values(ONLINE_PRICE_SOURCES).map((s) => s.budgetKey);
  const { data } = await admin.from("engine_controls").select("engine_key,status,details").in("engine_key", keys);
  return new Map(Object.entries(ONLINE_PRICE_SOURCES).map(([source, s]) => {
    const row = data?.find((r) => r.engine_key === s.budgetKey);
    const b = (row?.details as { balance?: { credits?: number; checked_at?: string } } | null)?.balance;
    const balance = row?.status !== "paused" && typeof b?.credits === "number" ? b.credits : null;
    return [source, { site: s.site, readCost: s.readCost, balance, checkedAt: b?.checked_at ?? null, canRead: balance != null && balance >= s.readCost, canSearch: balance != null && balance >= 1 }] as const;
  }));
}

type OnlinePrice = NonNullable<ReturnType<Awaited<ReturnType<typeof onlinePricesFor>>["priceFor"]>> & { scope?: "online" };

/** Dernier prix publié par le nouveau moteur pour chaque surveillance rattachée à un contexte d'observation (moins de 3 jours).
 * Zone « online » : prix du site de l'enseigne, magasin non confirmé, jamais présenté comme prix du magasin du ticket. Aucun appel externe. */
export async function reviewedPrices(admin: Admin, watchIds: string[]) {
  const out = new Map<string, OnlinePrice>();
  if (!watchIds.length) return out;
  const { data: links } = await admin.from("watch_observation_links").select("watch_id,observation_context_id,match_id").in("watch_id", watchIds);
  if (!links?.length) return out;
  const contextIds = [...new Set(links.map((l) => l.observation_context_id))];
  const [{ data: observations }, { data: contexts }, { data: matches }] = await Promise.all([
    admin.from("price_observations").select("price_context_id,unit_price,source,evidence,created_at").in("price_context_id", contextIds).eq("kind", "advertised").eq("reliability", "reviewed_provider")
      .gte("observed_on", new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)).order("created_at", { ascending: false }).limit(500),
    admin.from("price_contexts").select("id,zone_key").in("id", contextIds),
    admin.from("merchant_product_matches").select("id,merchant_ref,url,title,gtin").in("id", links.map((l) => l.match_id)),
  ]);
  for (const l of links) {
    const rows = (observations ?? []).filter((o) => o.price_context_id === l.observation_context_id);
    const latest = rows[0];
    const match = matches?.find((m) => m.id === l.match_id);
    const zone = contexts?.find((c) => c.id === l.observation_context_id)?.zone_key ?? "";
    if (!latest || !match) continue;
    const at = (latest.evidence as { fetched_at?: string } | null)?.fetched_at ?? latest.created_at;
    const site = ONLINE_PRICE_SOURCES[latest.source]?.site ?? null;
    const store = /^store:\d+$/.test(zone) ? zone.slice(6) : null;
    out.set(l.watch_id, { site, url: match.url, itemId: match.merchant_ref, upc: match.gtin, title: match.title, price: Number(latest.unit_price), wasPrice: null, promotion: null, inStock: true,
      observedAt: at, latestAt: at, failedAt: null, sources: [latest.source], store, location: store ? null : `Prix en ligne ${site ?? "de l'enseigne"}, magasin non confirmé`, localized: !!store,
      previousPrice: rows[1] ? Number(rows[1].unit_price) : null, changedAt: null, readings: rows.length, ...(store ? {} : { scope: "online" as const }) });
  }
  return out;
}

/** Prochain relevé réellement programmé par le planificateur général (engine_controls.launch_collection), pour les surveillances
 * autorisées et rattachées à une correspondance marchande : rien n'est promis sans programmation active. */
export async function scheduledCheck(admin: Admin, watchIds: string[]) {
  if (!watchIds.length) return null;
  const [{ data }, { data: authorized }, { data: links }] = await Promise.all([
    admin.from("engine_controls").select("status,details").eq("engine_key", "launch_collection").maybeSingle(),
    admin.from("monitoring_authorizations").select("watch_id").in("watch_id", watchIds).is("revoked_at", null),
    admin.from("watch_observation_links").select("watch_id").in("watch_id", watchIds),
  ]);
  const next = data?.status === "active" ? nextCollectionAt(data.details, new Date()) : null;
  if (!next) return null;
  const linked = new Set((links ?? []).map((l) => l.watch_id));
  return { next, watchIds: new Set((authorized ?? []).filter((a) => linked.has(a.watch_id)).map((a) => a.watch_id)) };
}

/** Statut réel de chaque surveillance, dernier relevé et prochaine vérification financée. Aucun appel externe. */
export async function monitoringFor(admin: Admin, watches: WatchFacts[]) {
  const receiptIds = [...new Set(watches.map((w) => w.receiptId))];
  const [reviewed, scheduled, online, stores, funding, { data: receipts }] = await Promise.all([
    reviewedPrices(admin, watches.map((w) => w.id)),
    scheduledCheck(admin, watches.map((w) => w.id)),
    onlinePricesFor(admin),
    receiptStores(admin, receiptIds),
    sourceFunding(admin),
    admin.from("receipts").select("id,merchants(official_domain)").in("id", receiptIds.length ? receiptIds : ["00000000-0000-0000-0000-000000000000"]),
  ]);
  const windowStart = refreshWindowStart().toISOString();
  const today = new Date().toISOString().slice(0, 10);
  const domainOf = (id: string) => (receipts?.find((r) => r.id === id)?.merchants as { official_domain: string | null } | null)?.official_domain ?? null;
  const prices = new Map<string, ReturnType<typeof online.priceFor>>();
  const byWatch = new Map<string, { monitor: Monitor; identified: boolean; lastCheckedAt: string | null; nextCheckAt: string | null }>();
  for (const w of watches) {
    const price = reviewed.get(w.id) ?? online.priceFor(w.gtin, stores.get(w.receiptId) ?? null);
    prices.set(w.id, price);
    const sources = [...funding.entries()].filter(([, f]) => f.site === domainOf(w.receiptId));
    // Un prix d'un autre magasin est indicatif : il ne vaut ni relevé local réussi ni surveillance financée du magasin de l'achat.
    const facts = priceFacts(price, windowStart, (s) => !!funding.get(s)?.canRead);
    const refreshFunded = facts.refreshFunded;
    const monitor = monitorStatus({ watchStatus: w.status, watchUntil: w.watchUntil, today, // Un relevé réellement programmé et financé pour cette surveillance vaut surveillance active, même avant son premier prix accepté.
      verifiedSource: !!w.verifiedSource || reviewed.has(w.id) || !!scheduled?.watchIds.has(w.id), ...facts,
      drop: !!price && w.paid != null && w.paid > price.price, 
      providerAvailable: sources.length > 0, identificationFunded: sources.some(([, f]) => f.canSearch) });
    byWatch.set(w.id, { monitor, identified: isIdentified(!!w.identified, online.knows(w.gtin)), lastCheckedAt: price?.latestAt ?? null,
      // Nouveau moteur : seule une programmation active annonce une prochaine vérification, à son horaire réel.
      nextCheckAt: scheduled?.watchIds.has(w.id) ? (monitor === "expired" || monitor === "suspended_policy" ? null : scheduled.next) : !reviewed.has(w.id) && refreshFunded && monitor !== "expired" && monitor !== "suspended_policy" ? online.nextCheckAt : null });
  }
  return { byWatch, online, prices };
}
