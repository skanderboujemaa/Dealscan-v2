import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import { identifyReceiptProducts } from "@/lib/product-identity.server";

import { sameKnowledgeGtin } from "../x1-intelligence";

type Admin = SupabaseClient<Database>;
export type ProviderIdentity = { gtin: string; itemId: string; title: string; brand: string | null };

/** Enregistre au catalogue interne une identité confirmée par la fiche d'un fournisseur (code-barres identique à celui que le
 * moteur avait lui-même déduit du ticket), puis reprend l'identification du ticket sans nouvelle lecture : contexte du magasin
 * imprimé et surveillance rattachée. Une fiche produit existante n'est jamais écrasée. Usage interne tant que les droits ne sont pas validés. */
export async function registerProviderIdentity(admin: Admin, itemId: string, identity: ProviderIdentity, provider: string) {
  const { data: item } = await admin.from("receipt_items").select("id,receipt_id,product_alias_id,analysis_id,upc,ean,merchant_reference").eq("id", itemId).maybeSingle();
  if (!item?.product_alias_id) return { status: "no_alias" as const };
  const { data: alias } = await admin.from("product_aliases").select("*").eq("id", item.product_alias_id).maybeSingle();
  if (!alias) return { status: "no_alias" as const };
  const evidence = (alias.evidence ?? {}) as Record<string, Json | undefined>;
  const tried = Array.isArray(evidence["triedGtins"]) ? evidence["triedGtins"] : [];
  const gtin = tried.find((g): g is string => typeof g === "string" && sameKnowledgeGtin(g, identity.gtin));
  if (!gtin) return { status: "gtin_not_derived_from_ticket" as const };
  const { data: known } = await admin.from("products").select("id").eq("gtin", gtin).maybeSingle();
  let productId = known?.id ?? null;
  if (!productId) {
    const { data: created, error } = await admin.from("products").insert({
      gtin, name: identity.title, brand: identity.brand, origin: "provider_internal", source: provider,
      source_url: `https://www.walmart.ca/fr/ip/${identity.itemId}`, license: "rights_not_validated",
      license_obligations: "Usage interne uniquement : ni redistribution ni mutualisation commerciale avant validation des droits du fournisseur.",
      data: { provider, providerItemId: identity.itemId } as NonNullable<Json>,
    }).select("id").single();
    if (error) throw error;
    productId = created.id;
  }
  if (alias.status !== "confirmed") {
    const { error } = await admin.from("product_aliases").update({
      status: "confirmed", gtin, product_id: productId, source: provider, version: alias.version + 1, updated_at: new Date().toISOString(),
      // learned : ces données fournisseur n'alimentent pas la connaissance partagée tant que les droits ne sont pas validés.
      evidence: { ...evidence, gtin, source: provider, providerItemId: identity.itemId, rights: "internal_only", learned: true,
        reason: "Code-barres confirmé par la fiche produit du fournisseur." } as NonNullable<Json>,
    }).eq("id", alias.id);
    if (error) throw error;
  }
  const reference = (item.upc || item.ean || item.merchant_reference)?.replace(/\s/g, "");
  if (!reference) throw new Error("Missing receipt reference");
  const reidentified = await identifyReceiptProducts(admin, item.receipt_id, fetch, { localOnly: true, openLookups: false, reference, analysisId: item.analysis_id });
  return { status: "registered" as const, productId, reidentified };
}
