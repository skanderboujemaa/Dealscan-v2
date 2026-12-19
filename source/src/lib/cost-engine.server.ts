import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { ONLINE_PRICE_SOURCES } from "./bluecart.server";
import { DEFAULT_ASSUMPTIONS, DEFAULT_THRESHOLDS, buildLedger, creditRate, projectUserCost, summarize, type PricingRegistry, type Thresholds } from "./cost-engine";
import { classifyReceiptCode } from "./product-identity";
import { parseDispatchSummary, parseStoredOcrUsage } from "./pe26-dispatch-summary";
import { creditForecast } from "./watch-status";

type Admin = SupabaseClient<Database>;
const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Tableau de bord économique : lecture seule des journaux existants, aucun appel fournisseur, aucune écriture. Réservé aux administrateurs par l'appelant. */
export async function loadCostDashboard(admin: Admin, now = new Date()) {
  const sources = Object.keys(ONLINE_PRICE_SOURCES);
  const [lookups, tasks, receipts, watches, controls, profiles, pe23] = await Promise.all([
    admin.from("product_source_lookups").select("source,gtin,found,fetched_at,payload").in("source", sources).or("gtin.like.search:%,gtin.like.item:%").limit(5000),
    admin.from("price_collection_tasks").select("id,provider,merchant,collection_key,item_id,gtin,status,outcome,cost,credits_spent,duration_ms,watch_count,updated_at,last_error").limit(5000),
    admin.from("receipts").select("id,user_id,created_at,file_size,total_amount,merchants(name,official_domain),receipt_analyses(is_current,metrics)").limit(5000),
    admin.from("price_watches").select("user_id,receipt_id,product_aliases(gtin,receipt_code,status),receipt_items!price_watches_receipt_item_id_fkey!inner(line_kind)").neq("receipt_items.line_kind", "fee").limit(5000),
    admin.from("engine_controls").select("engine_key,status,details").in("engine_key", ["cost_pricing", "cost_engine", "pricing_scope", ...Object.values(ONLINE_PRICE_SOURCES).map((s) => s.budgetKey)]),
    admin.from("profiles").select("id", { count: "exact", head: true }),
    (admin as unknown as {rpc(n:string,a:Record<string,unknown>):Promise<{data:unknown;error:unknown}>}).rpc("pe23_cost_summary", {}),
  ]);
  if (lookups.error || tasks.error || receipts.error || watches.error || controls.error) throw new Error("Lecture des journaux impossible");
  const detailsOf = (key: string) => (controls.data?.find((c) => c.engine_key === key)?.details ?? null) as Record<string, unknown> | null;
  const pricing = detailsOf("cost_pricing") as PricingRegistry | null;
  const settings = detailsOf("cost_engine") as { alerts?: Thresholds; assumptions?: Partial<typeof DEFAULT_ASSUMPTIONS>; paying_users?: number } | null;
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(settings?.alerts ?? {}) };
  const assumptions = { ...DEFAULT_ASSUMPTIONS, ...(settings?.assumptions ?? {}) };
  const gtinOf = (a: { gtin: string | null; receipt_code: string } | null) => (a ? a.gtin ?? classifyReceiptCode(a.receipt_code).gtinCandidates[0] ?? null : null);
  const beneficiaries = (watches.data ?? []).flatMap((w) => { const gtin = gtinOf(w.product_aliases as { gtin: string | null; receipt_code: string } | null); return gtin ? [{ gtin, userId: w.user_id, receiptId: w.receipt_id }] : []; });
  const lookupRows = (lookups.data ?? []).map((r) => { const p = (r.payload ?? {}) as Record<string, unknown>;
    return { source: r.source, key: r.gtin, found: r.found, at: r.fetched_at, forGtin: typeof p["requested_for_gtin"] === "string" ? p["requested_for_gtin"] : null, calls: num(p["calls"]), creditsTotal: num(p["credits_total"]), credits: num(p["credits"]), durationMs: num(p["duration_ms"]),
      upc: (p["offer"] as { upc?: string | null } | null)?.upc ?? null }; });
  const receiptRows = (receipts.data ?? []).map((r) => { const m = ((r.receipt_analyses as { is_current: boolean; metrics: Record<string, unknown> | null }[] | null)?.find((a) => a.is_current)?.metrics ?? {}) as Record<string, unknown>;
    const merchant = r.merchants as { name: string; official_domain: string | null } | null;
    return { id: r.id, userId: r.user_id, merchant: merchant?.official_domain ?? merchant?.name ?? null, at: r.created_at, fileSize: r.file_size, aiCalls: num(m["aiCalls"]), ocrMs: num(m["ocrMs"]), ocrReused: m["ocrReused"] === true, aliasReused: num(m["knowledgeEntriesReused"]) ?? 0, ocrUsage: parseStoredOcrUsage(m["ocrUsage"]), ocrModel: typeof m["ocrModel"] === "string" ? m["ocrModel"] : null, total: num(r.total_amount) }; });
  const entries = buildLedger({ lookups: lookupRows, receipts: receiptRows, beneficiaries, pricing, merchantOf: (p) => ONLINE_PRICE_SOURCES[p]?.site ?? null,
    tasks: (tasks.data ?? []).map((t) => ({ id: t.id, provider: t.provider, merchant: t.merchant, collectionKey: t.collection_key, itemId: t.item_id, gtin: t.gtin, status: t.status, outcome: t.outcome, cost: Number(t.cost), creditsSpent: num(t.credits_spent), durationMs: t.duration_ms, watchCount: t.watch_count, at: t.updated_at, error: t.last_error })) });
  const norm = (s: string | null) => (s ?? "").replace(/^0+/, "");
  const known = new Set(lookupRows.filter((r) => r.key.startsWith("item:") && r.found && r.upc).map((r) => norm(r.upc)));
  const identified = (watches.data ?? []).filter((w) => { const a = w.product_aliases as { gtin: string | null; receipt_code: string; status: string } | null; return a?.status === "confirmed" || known.has(norm(gtinOf(a))); }).length;
  const observations = lookupRows.filter((r) => r.key.startsWith("item:")).reduce((n, r) => n + Math.max(1, r.calls ?? 1), 0) + (tasks.data ?? []).filter((t) => t.status === "done" && t.outcome === "price_read").length;
  const month = now.toISOString().slice(0, 7);
  const [persistent, budget] = await Promise.all([admin.rpc("ocr_expense_month_summary", { p_month: month }), admin.rpc("ocr_reservation_budget_status")]);
  const ocrBudget = budget.error ? null : budget.data as { dailyLimit: number | null; used: number; alert: "disabled" | "blocked" | "risk" | "watch" | "ok"; resetAt: string };
  const persistentOcr = persistent.error ? null : persistent.data as { reserved: number; completed: number; unresolved: number; unknownBilling: number; confirmedCad: number | null; estimatedCad: number | null; inputTokens: number | null; outputTokens: number | null; missingUsage: number };
  const active = profiles.count ?? 0; const paying = Math.min(active, settings?.paying_users ?? 0);
  const summary = summarize(entries, { month, activeUsers: active, identifiedProducts: identified, observations, tickets: receiptRows.length, thresholds });
  const at = now.toISOString();
  const providers = Object.entries(ONLINE_PRICE_SOURCES).map(([key, s]) => {
    const row = controls.data?.find((c) => c.engine_key === s.budgetKey); const balance = num((row?.details as { balance?: { credits?: number } } | null)?.balance?.credits);
    const rate = creditRate(pricing, key, at); const reg = pricing?.providers[key];
    const watched = new Set(beneficiaries.map((b) => norm(b.gtin)).filter((g) => known.has(g))).size;
    return { key, label: reg?.label ?? key, site: s.site, status: row?.status ?? "missing", balance, readCredits: s.readCost, commercialCadPerCredit: rate.commercial, paidCadPerCredit: rate.paid, rateStatus: rate.status,
      forecast: creditForecast(balance, watched, s.readCost), plans: reg?.plans ?? [], currency: reg?.currency ?? null, fx: reg?.fx_to_cad ?? null, fxConfirmed: reg?.fx_confirmed === true, activePlan: reg?.active_plan ?? null, referencePlan: reg?.reference_plan ?? null };
  });
  // Projection aux hypothèses de référence, par forfait récurrent connu : sans mutualisation (partage commercial désactivé) et mutualisation requise pour tenir le plafond.
  const identEntries = entries.filter((e) => e.operation === "identification");
  const projections = providers.flatMap((p) => p.plans.filter((pl) => pl.kind !== "trial" && pl.price != null && pl.credits && p.fx != null).map((pl) => {
    const creditCad = (pl.price! / pl.credits!) * p.fx!;
    const mine = identEntries.filter((e) => e.provider === p.key).reduce((n, e) => n + (e.credits ?? 0), 0);
    const identCredits = identified > 0 ? mine / identified : p.readCredits;
    return { provider: p.label, plan: pl.name, creditCad, identCredits: Math.round(identCredits * 100) / 100, ...projectUserCost({ tickets: assumptions.tickets, products: assumptions.products, watchDays: assumptions.watch_days, readCredits: p.readCredits, identCredits, creditCad }) };
  }));
  const tickets = receiptRows.map((r) => { const mine = entries.filter((e) => e.receiptIds.includes(r.id)); const s = (f: (e: (typeof mine)[number]) => number | null) => Math.round(mine.reduce((n, e) => n + (f(e) ?? 0) / Math.max(1, e.receiptIds.length), 0) * 10000) / 10000;
    return { receiptId: r.id, merchant: r.merchant, total: r.total, at: r.at, operations: mine.length, credits: s((e) => e.credits), paidCad: s((e) => e.paidCad), commercialCad: s((e) => e.commercialCad),
      identificationCredits: Math.round(mine.filter((e) => e.operation === "identification").reduce((n, e) => n + (e.credits ?? 0), 0) * 100) / 100, watchCredits: Math.round(mine.filter((e) => e.operation === "price_watch").reduce((n, e) => n + (e.credits ?? 0), 0) * 100) / 100,
      unknown: mine.filter((e) => e.commercialCad == null).map((e) => e.engine) }; });
  const orphan = entries.filter((e) => e.provider && e.receiptIds.length === 0);
  return { generatedAt: at, pe23DispatchSummary: pe23.error ? null : parseDispatchSummary(pe23.data), persistentOcr, ocrBudget, coverageLimited: true, costRows: entries.map(e => ({ day: e.at.slice(0,10), provider: e.provider ?? (e.operation === "ticket_read" ? "Lovable IA" : "Non attribué"), engine: e.engine, merchant: e.merchant ?? "Non attribué", commercialCad: e.commercialCad, paidCad: e.paidCad, status: e.status, failed: e.failed })), ocrTelemetry: receiptRows.map(r => ({ day: r.at.slice(0,10), model: r.ocrModel, usage: r.ocrUsage, calls: r.aiCalls })), summary, users: { active, paying, free: active - paying }, thresholds, assumptions, providers, projections, tickets,
    unattributed: { operations: orphan.length, credits: Math.round(orphan.reduce((n, e) => n + (e.credits ?? 0), 0) * 100) / 100 },
    sharing: { commercial: (detailsOf("pricing_scope") as { commercial_sharing?: boolean } | null)?.commercial_sharing === true },
    unrecoverable: ["Prix facturé de la lecture du ticket par IA (durée connue, montant non journalisé)", "Appels fournisseurs antérieurs au suivi des crédits par fiche (écart entre le solde réel et le journal)", "Infrastructure variable et notifications (aucun compteur par opération)", "Frais de paiement et de distribution (aucun fournisseur de paiement actif)"],
    registryConfigured: !!pricing };
}
