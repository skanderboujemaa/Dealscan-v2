// Learning Engine — rejeu et apprentissage permanent à partir des données déjà enregistrées.
// Aucun OCR, aucune IA, aucun appel externe. Tout reste « observed » : jamais une règle universelle.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import { classifyReceiptCode } from "./product-identity";
import { buildMerchantKnowledge, lineStructure, mergeStructure, type StructureStats } from "./product-knowledge";

import { allUuidPages, chunks } from "./x1-pagination";
import { canLearnShared, sameKnowledgeGtin } from "./x1-intelligence";

type Admin = SupabaseClient<Database>;
function assertWrite(result: {error: unknown}) { if (result.error) throw result.error; }
const asJson = (v: unknown) => v as NonNullable<Json>;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {});

/** Reconstruit abréviations et profil de codes d'une enseigne depuis toutes ses correspondances confirmées (idempotent). */
export async function rebuildMerchantKnowledge(admin: Admin, merchantId: string) {
  const now = new Date().toISOString();
  const demoted = await allUuidPages(after => {
    const q = admin.from("product_aliases").select("id,evidence,version,status").eq("merchant_id", merchantId).eq("evidence->>relearn", "true").order("id").limit(200);
    return after ? q.gt("id", after) : q;
  });
  const rows = await allUuidPages(after => {
    const q = admin.from("product_aliases").select("id,receipt_code,gtin,product_id,descriptions,evidence,version").eq("merchant_id", merchantId).eq("status", "confirmed").order("id").limit(200);
    return after ? q.gt("id", after) : q;
  });
  const ids = [...new Set(rows.map(a => a.product_id).filter((x): x is string => !!x))];
  type Product = Pick<Database["public"]["Tables"]["products"]["Row"], "id"|"name"|"brand"|"data"|"origin"|"license"|"gtin">;
  const products = new Map<string, Product>();
  for (const batch of chunks(ids)) {
    const {data, error} = await admin.from("products").select("id,name,brand,data,origin,license,gtin").in("id", batch);
    if (error) throw error;
    for (const p of data ?? []) products.set(p.id,p);
  }
  const eligible = rows.filter(a => {
    const p = a.product_id ? products.get(a.product_id) : null;
    return !!p && sameKnowledgeGtin(a.gtin,p.gtin) && canLearnShared(p,a.evidence);
  });
  const built = buildMerchantKnowledge(merchantId, eligible.map(a => {
    const p = products.get(a.product_id!);
    const d = obj(p?.data);
    const texts = [d["product_name"], d["product_name_fr"], d["product_name_en"], d["generic_name_fr"], d["brands"], p?.name, p?.brand].filter((t): t is string => typeof t === "string");
    return { aliasKey: a.receipt_code, descriptions: a.descriptions ?? [], texts, hypothesis: a.gtin ? classifyReceiptCode(a.receipt_code).gtinCandidates.indexOf(a.gtin) : -1 };
  }));

  const existing = await allUuidPages(after => {
    const q = admin.from("receipt_knowledge").select("id,scope_key").eq("knowledge_type", "abbreviation").like("scope_key", `${merchantId}:%`).order("id").limit(200);
    return after ? q.gt("id", after) : q;
  });
  const byScope = new Map((existing ?? []).map((k) => [k.scope_key, k.id]));
  for (const [abbr, entry] of built.abbreviations) {
    const scope = `${merchantId}:${abbr}`;
    const id = byScope.get(scope);
    byScope.delete(scope);
    if (id) assertWrite(await admin.from("receipt_knowledge").update({ content: asJson(entry), updated_at: now }).eq("id", id));
    else assertWrite(await admin.from("receipt_knowledge").insert({ knowledge_type: "abbreviation", scope_key: scope, content: asJson(entry), validation_status: "observed" }));
  }
  // Une abréviation qui n'est plus soutenue par aucune correspondance confirmée perd ses significations.
  for (const [scope, id] of byScope) assertWrite(await admin.from("receipt_knowledge").update({ content: asJson({ abbr: scope.slice(merchantId.length + 1), merchantId, meanings: [] }), updated_at: now }).eq("id", id));

  const { data: prof, error: profileError } = await admin.from("receipt_knowledge").select("id").eq("knowledge_type", "receipt_code_profile").eq("scope_key", merchantId).maybeSingle();
  if (profileError) throw profileError;
  if (prof) assertWrite(await admin.from("receipt_knowledge").update({ content: asJson(built.counts), updated_at: now }).eq("id", prof.id));
  else assertWrite(await admin.from("receipt_knowledge").insert({ knowledge_type: "receipt_code_profile", scope_key: merchantId, content: asJson(built.counts), validation_status: "observed" }));

  for (const a of rows) if (obj(a.evidence)["learned"] !== true && obj(a.evidence)["relearn"] !== true) assertWrite(await admin.from("product_aliases").update({ evidence: asJson({ ...obj(a.evidence), learned: true }) }).eq("id", a.id).eq("version", a.version));
  for (const a of demoted ?? []) { const e = obj(a.evidence); delete e["relearn"]; if (a.status === "confirmed") e["learned"] = true; else delete e["learned"]; assertWrite(await admin.from("product_aliases").update({ evidence: asJson(e) }).eq("id", a.id).eq("version", a.version)); }
  return { aliases: rows.length, eligibleAliases: eligible.length, abbreviations: built.abbreviations.size, withdrawn: byScope.size, codeProfile: built.profile };
}

/** Structure d'un ticket déjà extrait, fusionnée une seule fois dans la connaissance de son enseigne. Les doublons sont ignorés. */
async function learnReceiptStructure(admin: Admin, analysis: { id: string; receipt_id: string; metrics: Json }) {
  const metrics = obj(analysis.metrics);
  const { data: claimed } = await admin.from("receipt_analyses").update({ metrics: asJson({ ...metrics, structureLearned: true }) })
    .eq("id", analysis.id).is("metrics->>structureLearned", null).select("id");
  if (!claimed?.length) return "already";
  try {
    const { data: receipt } = await admin.from("receipts").select("merchant_id,status,duplicate_status").eq("id", analysis.receipt_id).maybeSingle();
    if (!receipt?.merchant_id || receipt.status === "duplicate" || receipt.duplicate_status === "certain") return "skipped";
    const { data: items, error } = await admin.from("receipt_items").select("line_kind,merchant_reference,quantity,total_price,original_values").eq("analysis_id", analysis.id);
    if (error) throw error;
    const stats = lineStructure((items ?? []).map((i) => ({ ...i, corrected: i.original_values != null })));
    const { data: k } = await admin.from("receipt_knowledge").select("id,content").eq("knowledge_type", "receipt_structure").eq("scope_key", receipt.merchant_id).maybeSingle();
    const content = asJson(mergeStructure((k?.content as unknown as StructureStats) ?? null, stats));
    if (k) await admin.from("receipt_knowledge").update({ content, updated_at: new Date().toISOString() }).eq("id", k.id);
    else await admin.from("receipt_knowledge").insert({ knowledge_type: "receipt_structure", scope_key: receipt.merchant_id, content, validation_status: "observed" });
    return "learned";
  } catch (e) {
    await admin.from("receipt_analyses").update({ metrics: asJson(metrics) }).eq("id", analysis.id);
    throw e;
  }
}

/** Passe bornée appelée à chaque réveil : rattrape l'historique puis ne fait plus rien tant qu'aucune nouveauté n'existe. */
export async function replayLearning(admin: Admin) {
  const { data: dirty } = await admin.from("product_aliases").select("merchant_id")
    .or("and(status.eq.confirmed,evidence->>learned.is.null),evidence->>relearn.eq.true").limit(200);
  const merchants = [...new Set((dirty ?? []).map((d) => d.merchant_id))].slice(0, 3);
  const rebuilt = [];
  for (const m of merchants) rebuilt.push({ merchantId: m, ...(await rebuildMerchantKnowledge(admin, m)) });
  const { data: pending } = await admin.from("receipt_analyses").select("id,receipt_id,metrics")
    .eq("is_current", true).eq("checkpoint", "completed").is("metrics->>structureLearned", null).limit(5);
  const structure = { learned: 0, skipped: 0 };
  for (const a of pending ?? []) {
    const r = await learnReceiptStructure(admin, a);
    if (r === "learned") structure.learned++; else if (r === "skipped") structure.skipped++;
  }
  return { rebuilt, structure };
}

/** Correction d'un utilisateur : compteur observé par enseigne et par champ. Ne modifie aucune correspondance partagée. */
export async function recordCorrectionLearning(admin: Admin, receiptId: string, fields: string[]) {
  if (!fields.length) return;
  const { data: receipt } = await admin.from("receipts").select("merchant_id,status").eq("id", receiptId).maybeSingle();
  if (!receipt?.merchant_id || receipt.status === "duplicate") return;
  const { data: k } = await admin.from("receipt_knowledge").select("id,content").eq("knowledge_type", "user_correction").eq("scope_key", receipt.merchant_id).maybeSingle();
  const content = obj(k?.content);
  const counts = obj(content["fields"]) as Record<string, number>;
  for (const f of fields) counts[f] = (counts[f] ?? 0) + 1;
  const next = asJson({ fields: counts, correctedLines: Number(content["correctedLines"] ?? 0) + 1 });
  if (k) await admin.from("receipt_knowledge").update({ content: next, updated_at: new Date().toISOString() }).eq("id", k.id);
  else await admin.from("receipt_knowledge").insert({ knowledge_type: "user_correction", scope_key: receipt.merchant_id, content: next, validation_status: "observed" });
}
