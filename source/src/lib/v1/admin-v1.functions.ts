// Fonctions serveur de la file de correction ADMIN (V1). Le rôle est revérifié par le serveur à chaque appel
// (drapeau profiles.is_admin, faux par défaut) : masquer la page ne suffit pas. Aucune identité d'utilisateur
// n'est montrée à l'admin (ni courriel ni nom) : seulement le ticket, sa photo et les champs lus.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireV1Consent } from "./consent-middleware";
import { dataModel } from "./app-mode";
import { recognizeMerchant } from "./merchant-aliases";
import type { CheckCode, CheckField } from "./receipt-checks";
import type { V1Db } from "./receipts-v1.server";

const FORBIDDEN = "admin_only";
const PHOTO_URL_SECONDS = 120;
const FIELD_ORDER: CheckField[] = ["merchant", "purchase_date", "sku", "total"];

const adminDb = async () =>
  (await import("@/integrations/supabase/client.server")).supabaseAdmin as unknown as V1Db;

async function requireAdmin(userId: string) {
  if (dataModel(process.env) !== "v1") throw new Error("v1_disabled");
  const db = await adminDb();
  const { isAdmin } = await import("./receipts-v1.server");
  if (!(await isAdmin(db, userId))) throw new Error(FORBIDDEN);
  return db;
}

/** Rôle de l'utilisateur connecté (booléen seulement), pour afficher ou non le lien vers la file. */
export const getAdminRoleV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .handler(async ({ context }) => {
    if (dataModel(process.env) !== "v1") return { admin: false };
    const { isAdmin } = await import("./receipts-v1.server");
    return { admin: await isAdmin(await adminDb(), context.userId) };
  });

type QueueRow = {
  receipt_id: string;
  field: CheckField;
  created_at: string;
  receipts: { created_at: string; merchant_name_raw: string | null } | null;
};

/** File « À corriger » : tickets ayant au moins un champ douteux ouvert, du plus ancien au plus récent. */
export const listCorrectionQueueV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .handler(async ({ context }) => {
    const db = await requireAdmin(context.userId);
    const { data, error } = await db
      .from("receipt_checks")
      .select("receipt_id,field,created_at,receipts(created_at,merchant_name_raw)")
      .is("resolved_at", null)
      .order("created_at", { ascending: true })
      .limit(500);
    if (error) throw new Error("queue_unreadable");
    const byReceipt = new Map<
      string,
      { receiptId: string; receivedAt: string; merchantRead: string | null; fields: CheckField[] }
    >();
    for (const r of (data ?? []) as unknown as QueueRow[]) {
      const e = byReceipt.get(r.receipt_id) ?? {
        receiptId: r.receipt_id,
        receivedAt: r.receipts?.created_at ?? r.created_at,
        merchantRead: r.receipts?.merchant_name_raw?.slice(0, 80) ?? null,
        fields: [],
      };
      if (!e.fields.includes(r.field)) e.fields.push(r.field);
      byReceipt.set(r.receipt_id, e);
    }
    return {
      items: [...byReceipt.values()].map((e) => ({
        ...e,
        fields: [...e.fields].sort((a, b) => FIELD_ORDER.indexOf(a) - FIELD_ORDER.indexOf(b)),
      })),
    };
  });

type TicketRow = {
  id: string;
  status: string;
  merchant_name_raw: string | null;
  merchant_id: string | null;
  purchase_date: string | null;
  store_ref: string | null;
  total_cents: number | null;
  mime_type: string;
  storage_path: string;
  created_at: string;
  merchants: { name: string } | null;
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
    quantity: number | string | null;
    unit_price_cents: number | null;
  }[];
};

/** Un ticket de la file : photo (lien signé de courte durée), champs lus, champs douteux. L'ouverture est journalisée. */
export const getCorrectionTicketV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .validator((d) => z.object({ receiptId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const db = await requireAdmin(context.userId);
    const { data: row, error } = await db
      .from("receipts")
      .select(
        "id,status,merchant_name_raw,merchant_id,purchase_date,store_ref,total_cents,mime_type,storage_path,created_at,merchants(name)," +
          "receipt_checks(id,field,code,read_value,item_id,resolved_at)," +
          "receipt_items(id,line_number,raw_description,sku,quantity,unit_price_cents)",
      )
      .eq("id", data.receiptId)
      .maybeSingle();
    if (error) throw new Error("receipt_unreadable");
    if (!row) return null;
    const r = row as unknown as TicketRow;
    const { data: logged, error: logError } = await db.rpc("v1_admin_log_open", {
      p_admin: context.userId,
      p_receipt: r.id,
    });
    if (logError || logged !== "logged") throw new Error(FORBIDDEN);
    const lineOf = new Map(r.receipt_items.map((i) => [i.id, i.line_number]));
    const checks = r.receipt_checks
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
    // Enseigne : les enseignes possibles (ambiguë) ou toute la liste (inconnue). L'admin choisit, jamais l'app.
    let merchantChoices: { id: string; name: string }[] = [];
    if (checks.some((c) => c.field === "merchant")) {
      const { data: ms } = await db.from("merchants").select("id,name,aliases").order("name");
      const all = (ms ?? []) as { id: string; name: string; aliases: string[] }[];
      const rec = recognizeMerchant(r.merchant_name_raw, all);
      merchantChoices = (rec.status === "ambiguous" ? rec.candidates : all).map(({ id, name }) => ({
        id,
        name,
      }));
    }
    const signed = await db.storage
      .from("receipts")
      .createSignedUrl(r.storage_path, PHOTO_URL_SECONDS);
    return {
      id: r.id,
      receivedAt: r.created_at,
      merchantRead: r.merchant_name_raw,
      merchantName: r.merchants?.name ?? null,
      purchaseDate: r.purchase_date,
      storeRef: r.store_ref,
      totalCents: r.total_cents,
      photo: signed.data?.signedUrl ? { url: signed.data.signedUrl, mimeType: r.mime_type } : null,
      checks,
      merchantChoices,
      items: [...r.receipt_items]
        .sort((a, b) => a.line_number - b.line_number)
        .map((i) => ({
          line: i.line_number,
          description: i.raw_description,
          sku: i.sku,
          quantity: i.quantity == null ? null : Number(i.quantity),
          unitCents: i.unit_price_cents,
        })),
    };
  });

/** « Valider » : corrige UN champ douteux ; le serveur revalide la valeur avec les mêmes contrôles qu'avant. */
export const adminCorrectCheckV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) =>
    z.object({ checkId: z.string().uuid(), value: z.string().trim().min(1).max(40) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const db = await requireAdmin(context.userId);
    const { adminCorrectCheck } = await import("./receipts-v1.server");
    return { status: await adminCorrectCheck(db, context.userId, data.checkId, data.value) };
  });
