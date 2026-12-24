// Fonctions serveur des tickets V1. Le navigateur n'envoie que l'empreinte, le type et la taille ;
// le serveur revérifie le fichier reçu et décide de tout (enseigne, lignes, surveillances, délais).
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireV1Consent } from "./consent-middleware";
import { checkReceiptFile, receiptStoragePath, sha256Hex } from "../receipt-file";
import { policySchema } from "../policy-schema";
import { appMode, dataModel } from "./app-mode";
import { isV1ReceiptType, watchWindow } from "./receipt-v1";
import { recognizeMerchant } from "./merchant-aliases";
import type { CheckCode, CheckField } from "./receipt-checks";
import { SIMULATED_PRICE_PROVIDER } from "./simulated-price-provider";
import type { V1Db } from "./receipts-v1.server";

const fileInput = z.object({
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  mime: z.string().min(1).max(100),
  size: z.number().int().positive(),
  source: z.enum(["camera", "upload"]),
  /** Outil de test : réponse OCR ENREGISTRÉE à rejouer (simulation locale seulement ; ignorée sinon). */
  fixture: z
    .string()
    .regex(/^[a-z0-9-]{1,60}$/)
    .optional(),
});
const correctInput = z.object({
  checkId: z.string().uuid(),
  value: z.string().trim().min(1).max(40),
});
const idInput = z.object({ receiptId: z.string().uuid() });

function requireV1() {
  if (dataModel(process.env) !== "v1") throw new Error("v1_disabled");
}
const adminDb = async () =>
  (await import("@/integrations/supabase/client.server")).supabaseAdmin as unknown as V1Db;
const fileCheck = (mime: string, size: number) => {
  const c = checkReceiptFile(mime, size);
  if (!c.ok) return c;
  if (!isV1ReceiptType(mime))
    return {
      ok: false as const,
      code: "unsupported" as const,
      reason: "Format non pris en charge.",
    };
  return c;
};

/** Mode de l'app (booléens seulement). */
export const getAppMode = createServerFn({ method: "GET" }).handler(async () =>
  appMode(process.env),
);

/** Outil de test : réponses OCR enregistrées (fictives) proposées au scanner. Vide hors simulation locale. */
export const listOcrFixturesV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .handler(async () => {
    if (!appMode(process.env).simulation)
      return { fixtures: [] as { id: string; fr: string; en: string }[] };
    const { OCR_FIXTURES } = await import("./ocr-fixtures");
    return { fixtures: OCR_FIXTURES.map((f) => ({ id: f.id, fr: f.label.fr, en: f.label.en })) };
  });

export const prepareReceiptV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) => fileInput.parse(d))
  .handler(async ({ data, context }) => {
    requireV1();
    const check = fileCheck(data.mime, data.size);
    if (!check.ok) return { status: "invalid" as const, code: check.code };
    const db = context.supabase as unknown as V1Db;
    const { data: existing } = await db
      .from("receipts")
      .select("id")
      .eq("user_id", context.userId)
      .eq("file_hash", data.hash)
      .maybeSingle();
    if (existing) return { status: "duplicate" as const, receiptId: existing.id as string };
    return {
      status: "ready" as const,
      path: receiptStoragePath(context.userId, data.hash, data.mime),
    };
  });

export const registerReceiptV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) => fileInput.parse(d))
  .handler(async ({ data, context }) => {
    requireV1();
    const check = fileCheck(data.mime, data.size);
    if (!check.ok) return { status: "invalid" as const, code: check.code };
    const admin = await adminDb();
    const path = receiptStoragePath(context.userId, data.hash, data.mime);
    const { data: file, error: dl } = await admin.storage.from("receipts").download(path);
    if (dl || !file) return { status: "invalid" as const, code: "notFound" as const };
    const bytes = await file.arrayBuffer();
    if (bytes.byteLength !== data.size)
      return { status: "invalid" as const, code: "sizeMismatch" as const };
    if ((await sha256Hex(bytes)) !== data.hash)
      return { status: "invalid" as const, code: "hashMismatch" as const };
    const { data: row, error } = await admin
      .from("receipts")
      .insert({
        user_id: context.userId,
        file_hash: data.hash,
        storage_path: path,
        mime_type: data.mime,
        file_size: data.size,
      })
      .select("id")
      .single();
    if (error) {
      if (error.code === "23505") {
        const { data: dup } = await admin
          .from("receipts")
          .select("id")
          .eq("user_id", context.userId)
          .eq("file_hash", data.hash)
          .single();
        return { status: "duplicate" as const, receiptId: (dup?.id as string) ?? "" };
      }
      throw new Error("receipt_not_saved");
    }
    await admin.from("audit_log").insert({
      actor_id: context.userId,
      action: "receipt.created",
      entity: "receipt",
      entity_id: row.id,
      details: { source: data.source, size: data.size },
    });
    const { analyzeReceiptV1 } = await import("./receipts-v1.server");
    const analysis = await analyzeReceiptV1(admin, row.id as string, process.env, new Date(), {
      fixture: data.fixture ?? null,
    });
    return { status: "created" as const, receiptId: row.id as string, analysis };
  });

/** Relance la lecture d'un ticket resté en attente (propriétaire uniquement). */
export const analyzeMyReceiptV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) => idInput.parse(d))
  .handler(async ({ data, context }) => {
    requireV1();
    const db = context.supabase as unknown as V1Db;
    const { data: own } = await db
      .from("receipts")
      .select("id")
      .eq("id", data.receiptId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (!own) return { status: "unknown_receipt" as const };
    const { analyzeReceiptV1 } = await import("./receipts-v1.server");
    return { status: await analyzeReceiptV1(await adminDb(), data.receiptId, process.env) };
  });

export type V1ReceiptSummary = {
  id: string;
  status: string;
  failureCode: string | null;
  merchant: string | null;
  merchantRaw: string | null;
  purchaseDate: string | null;
  createdAt: string;
  totalCents: number | null;
  currency: string;
  lines: number;
  watched: number;
  simulated: boolean;
};

type ReceiptRow = {
  id: string;
  status: string;
  failure_code: string | null;
  merchant_name_raw: string | null;
  purchase_date: string | null;
  created_at: string;
  total_cents: number | null;
  currency: string;
  store_ref: string | null;
  mime_type: string;
  storage_path: string;
  merchant_id: string | null;
  merchants: { name: string } | null;
  receipt_analyses: { provider: string; model: string | null; created_at: string }[];
  receipt_checks: {
    id: string;
    field: CheckField;
    code: CheckCode;
    read_value: string | null;
    item_id: string | null;
    resolved_at: string | null;
  }[];
  receipt_items: {
    id: string;
    line_number: number;
    raw_description: string;
    sku: string | null;
    quantity: number | null;
    unit_price_cents: number | null;
    total_price_cents: number | null;
    watches: WatchJoin[] | WatchJoin | null;
  }[];
};
type OpportunityJoin = {
  id: string;
  status: string;
  potential_cents: number;
  reasons: string[];
  assessed_at: string;
  refund_declarations: { amount_cents: number; declared_at: string }[] | null;
};
type WatchJoin = {
  deadline: string | null;
  status: string;
  policy_id: string | null;
  opportunities: OpportunityJoin[] | OpportunityJoin | null;
};
const one = <T>(v: T[] | T | null | undefined): T | null =>
  Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
const watchOf = (i: ReceiptRow["receipt_items"][number]) => one(i.watches);
const RECEIPT_SELECT =
  "id,status,failure_code,merchant_name_raw,purchase_date,created_at,total_cents,currency,store_ref,mime_type,storage_path,merchant_id,merchants(name),receipt_analyses(provider,model,created_at),receipt_checks(id,field,code,read_value,item_id,resolved_at),receipt_items(id,line_number,raw_description,sku,quantity,unit_price_cents,total_price_cents,watches(deadline,status,policy_id,opportunities(id,status,potential_cents,reasons,assessed_at,refund_declarations(amount_cents,declared_at))))";

const summary = (r: ReceiptRow): V1ReceiptSummary => ({
  id: r.id,
  status: r.status,
  failureCode: r.failure_code,
  merchant: r.merchants?.name ?? null,
  merchantRaw: r.merchant_name_raw,
  purchaseDate: r.purchase_date,
  createdAt: r.created_at,
  totalCents: r.total_cents,
  currency: r.currency,
  lines: r.receipt_items.length,
  watched: r.receipt_items.filter((i) => watchOf(i)?.status === "active").length,
  simulated: r.receipt_analyses.some((a) => a.provider === "simulated"),
});

/** Lecture sous RLS : le client ne voit que ses tickets. */
export const listMyReceiptsV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .handler(async ({ context }) => {
    requireV1();
    const db = context.supabase as unknown as V1Db;
    const { data, error } = await db
      .from("receipts")
      .select(RECEIPT_SELECT)
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false });
    if (error) throw new Error("receipts_unreadable");
    return ((data ?? []) as unknown as ReceiptRow[]).map(summary);
  });

export const getMyReceiptV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .validator((d) => idInput.parse(d))
  .handler(async ({ data, context }) => {
    requireV1();
    const db = context.supabase as unknown as V1Db;
    const { data: row, error } = await db
      .from("receipts")
      .select(RECEIPT_SELECT)
      .eq("id", data.receiptId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (error) throw new Error("receipt_unreadable");
    if (!row) return null;
    const r = row as unknown as ReceiptRow;
    const policyIds = [
      ...new Set(r.receipt_items.map((i) => watchOf(i)?.policy_id).filter((x): x is string => !!x)),
    ];
    const skus = [...new Set(r.receipt_items.map((i) => i.sku).filter((x): x is string => !!x))];
    const [policies, profile, readings] = await Promise.all([
      policyIds.length
        ? db.from("policies").select("id,external_id,data").in("id", policyIds)
        : Promise.resolve({ data: [], error: null }),
      db.from("profiles").select("is_member").eq("id", context.userId).maybeSingle(),
      latestOnlinePrices(r.merchant_id, skus),
    ]);
    const policyRow =
      ((policies.data ?? []) as { id: string; external_id: string; data: unknown }[])[0] ?? null;
    const parsed = policyRow ? policySchema.safeParse(policyRow.data) : null;
    const policy = parsed?.success ? parsed.data : null;
    const member = (profile.data as { is_member: boolean | null } | null)?.is_member ?? null;
    const analysis = r.receipt_analyses[0] ?? null;
    const lineOf = new Map(r.receipt_items.map((i) => [i.id, i.line_number]));
    const openChecks = r.receipt_checks
      .filter((c) => !c.resolved_at)
      .map((c) => ({
        id: c.id,
        field: c.field,
        code: c.code,
        readValue: c.read_value,
        line: c.item_id ? (lineOf.get(c.item_id) ?? null) : null,
      }))
      .sort(
        (a, b) =>
          FIELD_ORDER.indexOf(a.field) - FIELD_ORDER.indexOf(b.field) ||
          (a.line ?? 0) - (b.line ?? 0),
      );
    // Enseigne à confirmer : les enseignes possibles (ambiguë) ou toute la liste (inconnue). Jamais choisie pour l'utilisateur.
    let merchantChoices: { id: string; name: string }[] = [];
    if (openChecks.some((c) => c.field === "merchant")) {
      const { data: ms } = await db.from("merchants").select("id,name,aliases").order("name");
      const all = (ms ?? []) as { id: string; name: string; aliases: string[] }[];
      const rec = recognizeMerchant(r.merchant_name_raw, all);
      merchantChoices = (rec.status === "ambiguous" ? rec.candidates : all).map(({ id, name }) => ({
        id,
        name,
      }));
    }
    return {
      checks: openChecks,
      merchantChoices,
      ...summary(r),
      storeRef: r.store_ref,
      mimeType: r.mime_type,
      storagePath: r.storage_path,
      analysis: analysis
        ? { provider: analysis.provider, model: analysis.model, at: analysis.created_at }
        : null,
      policy:
        policyRow && policy
          ? {
              externalId: policyRow.external_id,
              status: policy.policy_status,
              conditions: policy.conditions ?? [],
              exclusions: policy.exclusions ?? [],
            }
          : null,
      window: watchWindow(policy, r.purchase_date, member),
      items: [...r.receipt_items]
        .sort((a, b) => a.line_number - b.line_number)
        .map((i) => {
          const w = watchOf(i);
          const skuToCheck = openChecks.some((c) => c.field === "sku" && c.line === i.line_number);
          const notWatched = w
            ? null
            : skuToCheck
              ? "sku_to_check"
              : !r.merchants
                ? "merchant_unknown"
                : !r.purchase_date
                  ? "date_unknown"
                  : !i.sku
                    ? "sku_missing"
                    : !(i.unit_price_cents && i.unit_price_cents > 0)
                      ? "price_unknown"
                      : "not_watched";
          const opp = w ? one(w.opportunities) : null;
          const reading = i.sku ? (readings.get(i.sku) ?? null) : null;
          return {
            id: i.id,
            line: i.line_number,
            description: i.raw_description,
            sku: i.sku,
            quantity: i.quantity == null ? null : Number(i.quantity),
            unitCents: i.unit_price_cents,
            totalCents: i.total_price_cents,
            watch: w ? { deadline: w.deadline, status: w.status } : null,
            notWatched,
            // Prix EN LIGNE relevé (jamais un prix en magasin) : seulement pour une ligne surveillée.
            onlinePrice: w && reading ? reading : null,
            opportunity: opp
              ? {
                  id: opp.id,
                  status: opp.status,
                  // « Reçu » = dernier montant DÉCLARÉ par le client (jamais un versement DealScan).
                  declaredCents:
                    opp.status === "refund_received"
                      ? ([...(opp.refund_declarations ?? [])].sort((a, b) =>
                          b.declared_at.localeCompare(a.declared_at),
                        )[0]?.amount_cents ?? null)
                      : null,
                  potentialCents: opp.potential_cents,
                  reasons: opp.reasons ?? [],
                  assessedAt: opp.assessed_at,
                }
              : null,
          };
        }),
    };
  });

const FIELD_ORDER: CheckField[] = ["merchant", "purchase_date", "sku", "total"];

/** Corrige UN champ signalé « à vérifier » (propriétaire uniquement ; valeur revalidée par le serveur). */
export const correctReceiptCheckV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) => correctInput.parse(d))
  .handler(async ({ data, context }) => {
    requireV1();
    const { correctReceiptCheck } = await import("./receipts-v1.server");
    return {
      status: await correctReceiptCheck(await adminDb(), context.userId, data.checkId, data.value),
    };
  });

/** Dernier prix en ligne relevé par SKU chez l'enseigne du ticket (données publiques, table réservée au serveur). */
async function latestOnlinePrices(merchantId: string | null, skus: string[]) {
  const out = new Map<string, { priceCents: number; observedOn: string; simulated: boolean }>();
  if (!merchantId || !skus.length) return out;
  const { data, error } = await (
    await adminDb()
  )
    .from("online_price_readings")
    .select("sku,price_cents,observed_on,provider")
    .eq("merchant_id", merchantId)
    .in("sku", skus)
    .order("observed_on", { ascending: false })
    .order("observed_at", { ascending: false })
    .limit(200);
  if (error) throw new Error("online_prices_unreadable");
  for (const x of (data ?? []) as {
    sku: string;
    price_cents: number;
    observed_on: string;
    provider: string;
  }[])
    if (!out.has(x.sku))
      out.set(x.sku, {
        priceCents: x.price_cents,
        observedOn: x.observed_on,
        simulated: x.provider === SIMULATED_PRICE_PROVIDER,
      });
  return out;
}

/** Suppression par le propriétaire : la base d'abord (file d'effacement), le fichier ensuite. */
export const deleteMyReceiptV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) => idInput.parse(d))
  .handler(async ({ data, context }) => {
    requireV1();
    const admin = await adminDb();
    const { data: deleted, error } = await admin
      .from("receipts")
      .delete()
      .eq("id", data.receiptId)
      .eq("user_id", context.userId)
      .select("id");
    if (error) throw new Error("receipt_not_deleted");
    if (!deleted?.length) return { status: "not_found" as const };
    await admin.from("audit_log").insert({
      actor_id: context.userId,
      action: "receipt.deleted",
      entity: "receipt",
      entity_id: data.receiptId,
      details: {},
    });
    const { processFileDeletions } = await import("./privacy.server");
    const files = await processFileDeletions(admin as never);
    return { status: "deleted" as const, filesPending: files.failed };
  });
