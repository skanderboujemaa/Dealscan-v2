// Tickets V1 côté serveur : lecture (simulée en local), décision, enregistrement atomique. Le serveur fait autorité.
import type { SupabaseClient } from "@supabase/supabase-js";
import { policySchema, type PolicyData } from "../policy-schema";
import { v1SimulationRefusal } from "./local-mode";
import { torontoDay } from "./price-provider";
import { normalizeReceipt } from "../receipt-engine";
import { findOcrFixture } from "./ocr-fixtures";
import { ocrReadiness } from "./ocr-v1-provider.server";
import { replayFixture, type TokenUsage } from "./ocr-replay";
import { decideSecondPass } from "./ocr-second-pass";
import {
  planReceipt,
  simulatedReading,
  watchWindow,
  SIMULATED_OCR_MODEL,
  SIMULATED_OCR_PROVIDER,
  type MerchantRow,
} from "./receipt-v1";
import { dateProblem, skuProblem, type CheckCode, type CheckField } from "./receipt-checks";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type V1Db = SupabaseClient<any>;

export type AnalyzeOutcome = "saved" | "already_analyzed" | "unknown_receipt" | "ocr_unavailable";

/**
 * Lit et enregistre un ticket. En phase 2, seule la lecture SIMULÉE existe (base locale + DEALSCAN_V1_SIMULATION=true) :
 * aucun appel externe, aucune dépense. Sinon le ticket reste « en attente d'analyse ».
 */
export async function analyzeReceiptV1(
  admin: V1Db,
  receiptId: string,
  env: Record<string, string | undefined>,
  now = new Date(),
  opts: { fixture?: string | null } = {},
): Promise<AnalyzeOutcome> {
  if (v1SimulationRefusal(env)) return "ocr_unavailable";
  // Fournisseur réel demandé : jamais de lecture simulée à sa place ; il reste verrouillé en phase 6a.
  const ready = ocrReadiness(env);
  if (ready.provider !== "simulated") {
    if (!ready.ready) console.warn(`[dealscan] OCR V1 : ${ready.message.fr}`);
    return "ocr_unavailable";
  }
  const { data: receipt, error } = await admin
    .from("receipts")
    .select("id,user_id,status")
    .eq("id", receiptId)
    .maybeSingle();
  if (error) throw new Error("receipt_unreadable");
  if (!receipt) return "unknown_receipt";
  if (receipt.status !== "pending_analysis") return "already_analyzed";

  const { merchants, byMerchant, member } = await references(admin, receipt.user_id as string);
  const today = torontoDay(now);
  // Lecture simulée : ticket Best Buy fictif par défaut, ou réponse OCR ENREGISTRÉE choisie dans l'outil de test.
  const fixture = findOcrFixture(opts.fixture);
  const replay = fixture ? replayFixture(fixture, today) : null;
  const model = fixture ? `replay:${fixture.id}` : SIMULATED_OCR_MODEL;
  const usage: TokenUsage | null = replay ? replay.usage : null;
  let payload: Record<string, unknown>;
  if (replay && !replay.ok) {
    // Réponse invalide, refusée ou tronquée : refus propre, rien n'est deviné ; le ticket reste consultable.
    payload = {
      provider: SIMULATED_OCR_PROVIDER,
      model,
      extracted: { refused: replay.code },
      normalized: null,
      status: "failed",
      failure_code: "ocr_invalid_response",
      merchant_id: null,
      merchant_name_raw: null,
      store_ref: null,
      purchase_date: null,
      total_cents: null,
      currency: "CAD",
      items: [],
      checks: [],
      usage: tokens(usage),
    };
  } else {
    const extracted = replay?.ok ? replay.extraction : simulatedReading(today).extracted;
    const normalized = normalizeReceipt(extracted);
    const plan = planReceipt(normalized, merchants, byMerchant, member, { today });
    // Point d'extension « deuxième lecture » (avant la file admin) : désactivé par défaut, verrouillé dans le code.
    // Aucun lecteur n'est branché : la décision est toujours « non » et rien n'est appelé.
    const second = decideSecondPass(env, plan.checks);
    if (second.run) throw new Error("second_pass_not_wired");
    payload = {
      provider: SIMULATED_OCR_PROVIDER,
      model,
      extracted,
      normalized,
      status: plan.status,
      failure_code: plan.failure_code,
      merchant_id: plan.merchant_id,
      merchant_name_raw: plan.merchant_name_raw,
      store_ref: plan.store_ref,
      purchase_date: plan.purchase_date,
      total_cents: plan.total_cents,
      currency: plan.currency,
      items: plan.items.map(({ not_watched: _n, ...i }) => i),
      checks: plan.checks.map((c) => ({
        field: c.field,
        line_number: c.lineNumber,
        code: c.code,
        read_value: c.readValue,
      })),
      usage: tokens(usage),
    };
  }
  const { data, error: saveError } = await admin.rpc("v1_save_receipt_analysis", {
    p_receipt: receiptId,
    p_payload: payload,
  });
  if (saveError || typeof data !== "string") throw new Error("analysis_not_saved");
  return data as AnalyzeOutcome;
}

const tokens = (u: TokenUsage | null) =>
  u ? { input_tokens: u.inputTokens, output_tokens: u.outputTokens } : null;

/** Enseignes, politiques actives (une seule par enseigne, sinon doute = inconnue) et statut de membre. */
async function references(admin: V1Db, userId: string) {
  const [merchants, policies, profile] = await Promise.all([
    admin.from("merchants").select("id,name,aliases"),
    admin.from("policies").select("id,merchant_id,data").eq("is_active", true),
    admin.from("profiles").select("is_member").eq("id", userId).maybeSingle(),
  ]);
  if (merchants.error || policies.error || profile.error) throw new Error("reference_unreadable");
  const byMerchant = new Map<string, { id: string; data: PolicyData }>();
  for (const p of (policies.data ?? []) as { id: string; merchant_id: string; data: unknown }[]) {
    const parsed = policySchema.safeParse(p.data);
    if (!parsed.success) continue; // politique illisible = inconnue
    if (byMerchant.has(p.merchant_id))
      byMerchant.delete(p.merchant_id); // deux politiques actives = doute
    else byMerchant.set(p.merchant_id, { id: p.id, data: parsed.data });
  }
  return {
    merchants: (merchants.data ?? []) as MerchantRow[],
    byMerchant,
    member: (profile.data?.is_member as boolean | null) ?? null,
  };
}

export type CorrectOutcome =
  | "saved"
  | "already_resolved"
  | "unknown_check"
  | "invalid_value"
  | "date_unreadable"
  | "date_future"
  | "date_too_old"
  | "sku_unreadable"
  | CheckCode;

type CheckRow = {
  id: string;
  field: CheckField;
  item_id: string | null;
  resolved_at: string | null;
};
type ItemRow = { id: string; sku: string | null; unit_price_cents: number | null };

/**
 * Corrige UN champ signalé, après validation par le serveur (la valeur du navigateur n'est jamais crue telle quelle).
 * Recalcule les surveillances : date, enseigne et SKU critiques ; aucune surveillance sur un champ encore à vérifier.
 */
export async function correctReceiptCheck(
  admin: V1Db,
  userId: string,
  checkId: string,
  rawValue: string,
  now = new Date(),
): Promise<CorrectOutcome> {
  const { data: check, error } = await admin
    .from("receipt_checks")
    .select("id,receipt_id,user_id,field,item_id,resolved_at")
    .eq("id", checkId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("check_unreadable");
  if (!check) return "unknown_check";
  if (check.resolved_at) return "already_resolved";
  return applyCorrection(admin, check as OpenCheck, rawValue, now, (payload) =>
    admin.rpc("v1_correct_receipt_check", {
      p_user: userId,
      p_check: check.id,
      p_payload: payload,
    }),
  );
}

/** Rôle admin : lu en base par le serveur (drapeau profiles.is_admin, faux par défaut). Jamais une valeur du navigateur. */
export async function isAdmin(admin: V1Db, userId: string): Promise<boolean> {
  const { data, error } = await admin
    .from("profiles")
    .select("is_admin")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error("profile_unreadable");
  return (data as { is_admin?: boolean } | null)?.is_admin === true;
}

export type AdminCorrectOutcome = CorrectOutcome | "forbidden";

/**
 * File « À corriger » : un ADMIN corrige UN champ douteux (l'utilisateur ne corrige jamais sa lecture).
 * Mêmes contrôles qu'avant ; la base revérifie le rôle et journalise l'ancienne et la nouvelle valeur.
 */
export async function adminCorrectCheck(
  admin: V1Db,
  adminId: string,
  checkId: string,
  rawValue: string,
  now = new Date(),
): Promise<AdminCorrectOutcome> {
  if (!(await isAdmin(admin, adminId))) return "forbidden";
  const { data: check, error } = await admin
    .from("receipt_checks")
    .select("id,receipt_id,user_id,field,item_id,resolved_at")
    .eq("id", checkId)
    .maybeSingle();
  if (error) throw new Error("check_unreadable");
  if (!check) return "unknown_check";
  if (check.resolved_at) return "already_resolved";
  return applyCorrection(admin, check as OpenCheck, rawValue, now, (payload) =>
    admin.rpc("v1_admin_correct_check", {
      p_admin: adminId,
      p_check: check.id,
      p_payload: payload,
    }),
  ) as Promise<AdminCorrectOutcome>;
}

type OpenCheck = {
  id: string;
  receipt_id: string;
  user_id: string;
  field: CheckField;
  item_id: string | null;
};

async function applyCorrection(
  admin: V1Db,
  check: OpenCheck,
  rawValue: string,
  now: Date,
  save: (payload: unknown) => PromiseLike<{ data: unknown; error: unknown }>,
): Promise<CorrectOutcome> {
  const userId = check.user_id;
  const [receipt, items, checks] = await Promise.all([
    admin
      .from("receipts")
      .select("id,merchant_id,purchase_date")
      .eq("id", check.receipt_id)
      .single(),
    admin
      .from("receipt_items")
      .select("id,sku,unit_price_cents")
      .eq("receipt_id", check.receipt_id),
    admin
      .from("receipt_checks")
      .select("id,field,item_id,resolved_at")
      .eq("receipt_id", check.receipt_id),
  ]);
  if (receipt.error || items.error || checks.error) throw new Error("receipt_unreadable");
  const refs = await references(admin, userId);
  const today = torontoDay(now);
  const field = check.field as CheckField;
  let merchantId = receipt.data.merchant_id as string | null;
  let date = receipt.data.purchase_date as string | null;
  const skus = new Map(((items.data ?? []) as ItemRow[]).map((i) => [i.id, i.sku]));
  const value = rawValue.trim();
  let stored: string;
  if (field === "merchant") {
    if (!refs.merchants.some((m) => m.id === value)) return "invalid_value";
    merchantId = stored = value;
  } else if (field === "purchase_date") {
    const p = dateProblem(value, today);
    if (p) return p;
    date = stored = value;
  } else if (field === "total") {
    // Saisie en dollars (« 863,41 » ou « 863.41 ») convertie en cents par le serveur.
    const m = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(value.replace(/\s|\$/g, ""));
    if (!m) return "invalid_value";
    stored = String(Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0")));
  } else {
    const merchantName = refs.merchants.find((m) => m.id === merchantId)?.name ?? null;
    const p = /^[0-9]{1,20}$/.test(value) ? skuProblem(value, merchantName) : "sku_unreadable";
    if (p) return p;
    skus.set(check.item_id as string, value);
    stored = value;
  }
  const open = ((checks.data ?? []) as CheckRow[]).filter(
    (c) => !c.resolved_at && c.id !== check.id,
  );
  const blocked = open.some((c) => c.field === "merchant" || c.field === "purchase_date");
  const skuOpen = new Set(open.filter((c) => c.field === "sku").map((c) => c.item_id));
  const policy = merchantId ? (refs.byMerchant.get(merchantId) ?? null) : null;
  const window = watchWindow(policy?.data ?? null, date, refs.member);
  const watches =
    merchantId && date && !blocked
      ? ((items.data ?? []) as ItemRow[])
          .filter((i) => skus.get(i.id) && !skuOpen.has(i.id) && (i.unit_price_cents ?? 0) > 0)
          .map((i) => ({ item_id: i.id, policy_id: policy?.id ?? null, deadline: window.deadline }))
      : [];
  const failure = open.length
    ? "checks_pending"
    : !merchantId
      ? "merchant_unknown"
      : !date
        ? "purchase_date_unknown"
        : watches.length === 0
          ? "nothing_to_watch"
          : null;
  const { data, error: rpcError } = await save({
    value: stored,
    plan: { status: failure ? "needs_review" : "completed", failure_code: failure, watches },
  });
  if (rpcError || typeof data !== "string") throw new Error("correction_not_saved");
  return data as CorrectOutcome;
}
