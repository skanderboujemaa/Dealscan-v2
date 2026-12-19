import { chooseHypothesis, validBarcode } from "./decision-core.ts";
// Identification et correspondance marchande automatiques : le moteur crée lui-même les autorisations individuelles dans l'enveloppe
// approuvée (ds_ident_auto_grant), puis déroule le circuit existant (réservation, envoi unique, règlement, preuve) ligne par ligne.
// Rien n'est choisi ici : code-barres, magasin et plafonds sont vérifiés en base ; la bibliothèque interne passe toujours avant un appel.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import { receiptStores } from "@/lib/bluecart.server";
import { autoOutcome, requalifyTargets } from "@/lib/ident/ident-pilot";


type Admin = SupabaseClient<Database>;
type Rpc = (name: string, args: Record<string, unknown>) => Promise<unknown>;
const PROVIDER = "bluecart";

/** Passe sur les lignes de tickets récentes sans autorisation : réutilise une correspondance déjà vérifiée (gratuit), sinon demande
 * une autorisation à la base. Sans enveloppe ouverte, rien n'est créé et le décompte rendu sert d'estimation. */
export async function openAutoGrants(admin: Admin, rpc: Rpc) {
  const out: Record<string, number> = {};
  const count = (k: string) => { out[k] = (out[k] ?? 0) + 1; };
  const since = new Date(Date.now() - 35 * 86_400_000).toISOString();
  const { data } = await admin.from("receipt_items").select("id,receipt_id,product_id,product_alias_id,receipt_analyses!inner(is_current),receipts!inner(merchant_id)")
    .eq("line_kind", "product").not("product_alias_id", "is", null).eq("receipt_analyses.is_current", true).gte("created_at", since).order("created_at", { ascending: false }).limit(200);
  const rows = (data ?? []) as unknown as { id: string; receipt_id: string; product_id: string | null; product_alias_id: string | null; receipts: { merchant_id: string | null } | null }[];
  if (!rows.length) return out;
  const ids = rows.map((r) => r.id);
  const aliasIds = [...new Set(rows.map((r) => r.product_alias_id).filter((v): v is string => !!v))];
  const [{ data: grants }, stores, { data: aliases }, { data: watches }] = await Promise.all([
    admin.from("ds_ident_grant").select("item_id").eq("provider", PROVIDER).in("item_id", ids),
    receiptStores(admin, rows.map((r) => r.receipt_id)),
    aliasIds.length ? admin.from("product_aliases").select("id,evidence").in("id", aliasIds) : Promise.resolve({ data: [] as { id: string; evidence: Json }[] }),
    admin.from("price_watches").select("id,receipt_item_id").in("receipt_item_id", ids),
  ]);
  const possible = [...new Set((aliases??[]).flatMap(a=>{
    const t=(a.evidence as {triedGtins?:unknown}|null)?.triedGtins;
    return Array.isArray(t)?t.filter((g):g is string=>validBarcode(g)&&g.length===13):[];
  }))];
  const known=new Set<string>(), hints=new Set<string>();
  for(let i=0;i<possible.length;i+=80){
    const batch=possible.slice(i,i+80);
    const [catalogue,cached]=await Promise.all([
      admin.from("products").select("gtin").in("gtin",batch),
      admin.from("product_source_lookups").select("gtin").eq("source","upcitemdb").eq("found",true).in("gtin",batch)
    ]);
    if(catalogue.error || cached.error) throw Error("hypothesis_lookup_failed");
    for(const row of catalogue.data??[]) if(row.gtin) known.add(row.gtin);
    for(const row of cached.data??[]) if(row.gtin) hints.add(row.gtin);
  }
  const granted = new Set((grants ?? []).map((g) => g.item_id));

  for (const r of rows) {
    if (granted.has(r.id) || !watches?.some(w => w.receipt_item_id === r.id)) continue;
    const tried = (aliases?.find((a) => a.id === r.product_alias_id)?.evidence as { triedGtins?: unknown } | null)?.triedGtins;
    const hypothesis = chooseHypothesis(tried,known,hints);
    const store = stores.get(r.receipt_id)?.replace(/^0+(?=\d)/, "") ?? null;
    const status = String(await rpc("ds_ident_auto_grant", { p_item: r.id, p_expected: hypothesis ? hypothesis.padStart(14, "0") : null, p_store: store }).catch(() => "error"));
    count(status);
    // L'identité connue seule ne prouve jamais le magasin.
    if (status==="already_matched") count("reuse_identity_only");
  }
  // Requalification : une correspondance mise en doute par un relevé rouvre une autorisation, décidée en base (surveillance ouverte,
  // enveloppe, deux tentatives par 30 jours, 12 h d'écart). La bibliothèque interne passe avant : une autre correspondance vérifiée se réutilise.
  const productIds = [...new Set(rows.map((r) => r.product_id).filter((v): v is string => !!v))];
  const { data: doubted } = productIds.length
    ? await admin.from("merchant_product_matches").select("product_id,merchant_id,evidence").eq("status", "invalidated").in("product_id", productIds)
    : { data: [] as { product_id: string; merchant_id: string; evidence: Json }[] };
  const targets = requalifyTargets(
    rows.map((r) => ({ id: r.id, product_id: r.product_id, merchant_id: r.receipts?.merchant_id ?? null })),
    (doubted ?? []).filter((m) => (m.evidence as { requalify?: unknown } | null)?.requalify === true),
    new Set((watches ?? []).map((w) => w.receipt_item_id).filter((v): v is string => !!v)),
  );
  for (const t of targets) {
    const row = rows.find((r) => r.id === t.item)!;
    const store = stores.get(row.receipt_id)?.replace(/^0+(?=\d)/, "") ?? null;
    const status = String(await rpc("ds_match_requalify_open", { p_item: t.item, p_store: store }).catch(() => "error"));
    count(`requalify_${status}`);
    if(status==="library_match") count("reuse_identity_only");
  }
  return out;
}

/** Déroule les autorisations ouvertes : six pas au plus par ligne et par passage, arrêt général sur toute facturation incertaine ou
 * tout refus de réservation, relais quand le temps imparti est écoulé. Une ligne terminée (confirmée ou non) est close et n'est plus rejouée. */
export async function runAutoIdentification(admin: Admin, rpc: Rpc, step: (item: string) => Promise<Response>, budgetMs = 45_000) {
  const begun = Date.now();
  const opened = await openAutoGrants(admin, rpc);
  const { data: grants } = await admin.from("ds_ident_grant").select("item_id").eq("provider", PROVIDER).eq("enabled", true).gt("expires_at", new Date().toISOString()).limit(50);
  const log: Record<string, unknown>[] = [];
  let halted = false, more = false;
  outer: for (const g of grants ?? []) {
    for (let i = 0; i < 6; i++) {
      if (Date.now() - begun > budgetMs) { more = true; break outer; }
      let r: { status?: unknown; reason?: unknown; operation?: unknown; catalog?: { status?: unknown } | null };
      try { const res = await step(g.item_id); r = res.ok ? ((await res.json()) as typeof r) : { status: "unavailable" }; } catch { r = { status: "unavailable" }; }
      const outcome = autoOutcome(r);
      log.push({ item: g.item_id, status: r.status ?? null, reason: r.reason ?? null, operation: r.operation ?? null, catalog: r.catalog?.status ?? null });
      if (outcome === "close") {
        await rpc("ds_ident_close_grant", { p_item: g.item_id }).catch(() => null);
        // Une requalification se clôt d'après l'état en base : confirmée seulement si la fiche a de nouveau vérifié la correspondance.
        const settled = await rpc("ds_match_requalify_settle", { p_item: g.item_id }).catch(() => null);
        if (settled === "confirmed" || settled === "unconfirmed") log.push({ item: g.item_id, requalification: settled });
        break;
      }
      if (outcome === "halt") { halted = true; break outer; }
    }
  }
  const relayed = more && !halted ? await rpc("wake_ident", {}).catch(() => 0) : 0;
  const summary = { at: new Date().toISOString(), opened, steps: log.length, halted, relayed };
  await admin.from("engine_controls").upsert({ engine_key: "ident_auto", status: "active", details: { last: summary, log: log.slice(-40) } as NonNullable<Json>, updated_at: summary.at }, { onConflict: "engine_key" }).then(() => undefined, () => undefined);
  return { ...summary, log };
}
