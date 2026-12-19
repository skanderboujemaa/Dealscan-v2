import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { offerSearchTerm } from "@/lib/search-provider";
import { UPCITEMDB_KEY } from "@/lib/bluecart.server";
import { searchTerms } from "@/lib/ident/ident-pilot";

type Admin = SupabaseClient<Database>;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Indices de recherche d'une ligne de ticket, sans rien de saisi à la main : codes-barres que le moteur a déduits de la référence
 * imprimée, libellé du ticket, catalogue interne, puis bases gratuites de codes-barres (réponse conservée, une consultation par code).
 * Ces noms servent à chercher et à choisir la fiche à lire ; ils ne confirment jamais une identité. */
export async function identHints(admin: Admin, itemId: string, fetchImpl: typeof fetch = fetch, expected?: string) {
  const { data: item } = await admin.from("receipt_items").select("raw_description,product_alias_id").eq("id", itemId).maybeSingle();
  if (!item?.product_alias_id) return null;
  const { data: alias } = await admin.from("product_aliases").select("evidence").eq("id", item.product_alias_id).maybeSingle();
  const tried = (alias?.evidence as { triedGtins?: unknown } | null)?.triedGtins;
  const gtins = Array.isArray(tried) ? tried.filter((g): g is string => typeof g === "string" && /^\d{13}$/.test(g) && (!expected || g.padStart(14,"0")===expected)) : [];
  if (!gtins.length) return null;
  const found: { name: string; brand: string | null; source: string }[] = [];
  const { data: known } = await admin.from("products").select("name,brand").in("gtin", gtins);
  for (const p of known ?? []) if (p.name) found.push({ name: p.name, brand: p.brand, source: "catalogue interne" });
  const { data: cached } = await admin.from("product_source_lookups").select("gtin,found,payload").eq("source", UPCITEMDB_KEY).in("gtin", gtins);
  for (const gtin of gtins.slice(0, 2)) {
    const row = cached?.find((c) => c.gtin === gtin);
    let payload = row?.payload as { title?: unknown; brand?: unknown } | null | undefined;
    if (!row && !found.length) {
      const res = await fetchImpl(`https://api.upcitemdb.com/prod/trial/lookup?upc=${gtin.replace(/^0(?=\d{12}$)/, "")}`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
      if (!res?.ok) continue;
      const first = ((await res.json().catch(() => null)) as { items?: Record<string, unknown>[] } | null)?.items?.[0];
      const title = str(first?.["title"]);
      payload = title ? { title, brand: str(first?.["brand"]) } : { title: null };
      await admin.from("product_source_lookups").upsert({ source: UPCITEMDB_KEY, gtin, found: !!title, fetched_at: new Date().toISOString(),
        license: "UPCitemdb (offre gratuite) : recherche seulement, non redistribué", payload: payload as never }, { onConflict: "source,gtin" });
    }
    const title = str(payload?.title);
    if (title) found.push({ name: title, brand: str(payload?.brand), source: UPCITEMDB_KEY });
  }
  const refs = found.map((f) => ({ name: f.name, brand: f.brand }));
  const first = found[0];
  const full = first ? offerSearchTerm({ brand: first.brand, name: first.name, quantityLabel: null }) : "";
  // Premier terme inchangé (désignation complète), puis variantes plus larges : chacune n'est envoyée qu'une fois.
  const terms = [...new Map([full, ...searchTerms(refs)].filter(Boolean).map((t) => [t.toLowerCase(), t])).values()];
  return { label: item.raw_description, names: found.map((f) => f.name), refs, terms, termSource: first?.source ?? null };
}

/** Mémoire partagée des refus d'identification, par fournisseur et par code-barres : fiches refusées (motifs seulement) et
 * termes déjà cherchés sans candidat compatible. Aucune donnée personnelle ni contenu fournisseur ; évite de repayer la même recherche. */
export type IdentRefusals = { items: Record<string, string[]>; emptyTerms: string[] };
const refusalSource = (provider: string) => `ident_refusals:${provider}`;
export async function readRefusals(admin: Admin, provider: string, gtin: string): Promise<IdentRefusals> {
  const { data } = await admin.from("product_source_lookups").select("payload").eq("source", refusalSource(provider)).eq("gtin", gtin).maybeSingle();
  const p = data?.payload as { items?: unknown; emptyTerms?: unknown } | null | undefined;
  const items: Record<string, string[]> = {};
  if (p?.items && typeof p.items === "object") for (const [k, v] of Object.entries(p.items as Record<string, unknown>)) if (Array.isArray(v)) items[k] = v.filter((x): x is string => typeof x === "string");
  return { items, emptyTerms: Array.isArray(p?.emptyTerms) ? p.emptyTerms.filter((x): x is string => typeof x === "string") : [] };
}
export async function recordRefusals(admin: Admin, provider: string, gtin: string, add: { items?: Record<string, string[]>; emptyTerm?: string | null }) {
  const now = await readRefusals(admin, provider, gtin);
  const payload: IdentRefusals = { items: { ...now.items, ...(add.items ?? {}) }, emptyTerms: add.emptyTerm && !now.emptyTerms.some((t) => t.toLowerCase() === add.emptyTerm!.toLowerCase()) ? [...now.emptyTerms, add.emptyTerm] : now.emptyTerms };
  await admin.from("product_source_lookups").upsert({ source: refusalSource(provider), gtin, found: false, fetched_at: new Date().toISOString(), license: "internal", payload: payload as never }, { onConflict: "source,gtin" });
}
