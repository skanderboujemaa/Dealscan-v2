// Fonctions serveur V1 : preuve et déclaration du client, Wallet, Accueil.
// Le navigateur n'envoie que l'empreinte, le type et la taille de la preuve, et un montant à vérifier par le serveur.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireV1Consent } from "./consent-middleware";
import { dataModel } from "./app-mode";
import { torontoDay } from "./price-provider";
import type { V1Db } from "./receipts-v1.server";
import { DECLARABLE_STATUSES, isPossible, proofStoragePath } from "./wallet-v1";

function requireV1() {
  if (dataModel(process.env) !== "v1") throw new Error("v1_disabled");
}
const adminDb = async () =>
  (await import("@/integrations/supabase/client.server")).supabaseAdmin as unknown as V1Db;

const proofInput = z.object({
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  mime: z.string().min(1).max(100),
  size: z.number().int().positive(),
});

/** Vérifie que l'opportunité est au client et donne le chemin où déposer la preuve. */
export const prepareProofV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) => proofInput.extend({ opportunityId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    requireV1();
    const { proofFileOk } = await import("./wallet-v1.server");
    if (!proofFileOk(data.mime, data.size)) return { status: "invalid" as const };
    const db = context.supabase as unknown as V1Db;
    const { data: own } = await db
      .from("opportunities")
      .select("id")
      .eq("id", data.opportunityId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (!own) return { status: "unknown_opportunity" as const };
    return {
      status: "ready" as const,
      path: proofStoragePath(context.userId, data.opportunityId, data.hash, data.mime),
    };
  });

export const declareRefundV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) =>
    z
      .object({
        opportunityId: z.string().uuid(),
        status: z.enum(DECLARABLE_STATUSES),
        amountCents: z.number().int().positive().max(100_000_000).nullable().optional(),
        proof: proofInput.nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    requireV1();
    const { declareRefund } = await import("./wallet-v1.server");
    return { status: await declareRefund(await adminDb(), context.userId, data) };
  });

type OppRow = {
  id: string;
  status: string;
  potential_cents: number;
  updated_at: string;
  watches: {
    deadline: string | null;
    receipt_items: { raw_description: string; receipt_id: string } | null;
  } | null;
  refund_declarations:
    { amount_cents: number; declared_at: string; proof_path?: string | null }[] | null;
};
const OPP_SELECT =
  "id,status,potential_cents,updated_at,watches(deadline,receipt_items(raw_description,receipt_id)),refund_declarations(amount_cents,declared_at,proof_path)";

export type V1OpportunityLine = {
  id: string;
  status: string;
  potentialCents: number;
  item: string | null;
  receiptId: string | null;
  deadline: string | null;
  declaredCents: number | null;
  declaredAt: string | null;
  /** Une preuve de remboursement a été ajoutée (booléen seulement). */
  proofAdded: boolean;
};

const toLine = (o: OppRow): V1OpportunityLine => {
  const last = [...(o.refund_declarations ?? [])].sort((a, b) =>
    b.declared_at.localeCompare(a.declared_at),
  )[0];
  return {
    id: o.id,
    status: o.status,
    potentialCents: o.potential_cents,
    item: o.watches?.receipt_items?.raw_description ?? null,
    receiptId: o.watches?.receipt_items?.receipt_id ?? null,
    deadline: o.watches?.deadline ?? null,
    declaredCents: o.status === "refund_received" && last ? last.amount_cents : null,
    declaredAt: o.status === "refund_received" && last ? last.declared_at : null,
    proofAdded: o.status === "refund_received" && !!last?.proof_path,
  };
};

async function myOpportunities(db: V1Db, userId: string) {
  const { data, error } = await db
    .from("opportunities")
    .select(OPP_SELECT)
    .eq("user_id", userId)
    .order("updated_at", { ascending: false })
    .limit(200);
  if (error) throw new Error("opportunities_unreadable");
  return ((data ?? []) as unknown as OppRow[]).map(toLine);
}

/** Wallet calculé par le serveur ; « reçu » = déclaré par le client ; rien n'est retirable. */
export const getMyWalletV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .handler(async ({ context }) => {
    requireV1();
    const { walletTotals } = await import("./wallet-v1.server");
    const [totals, lines] = await Promise.all([
      walletTotals(await adminDb(), context.userId),
      myOpportunities(context.supabase as unknown as V1Db, context.userId),
    ]);
    return { totals, lines };
  });

export const getMyHomeV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .handler(async ({ context }) => {
    requireV1();
    const db = context.supabase as unknown as V1Db;
    const today = torontoDay(new Date());
    const { walletTotals } = await import("./wallet-v1.server");
    const [totals, lines, receipts, watches] = await Promise.all([
      walletTotals(await adminDb(), context.userId),
      myOpportunities(db, context.userId),
      db
        .from("receipts")
        .select("id", { count: "exact", head: true })
        .eq("user_id", context.userId),
      db
        .from("watches")
        .select("deadline")
        .eq("user_id", context.userId)
        .eq("status", "active")
        .gte("deadline", today)
        .order("deadline", { ascending: true })
        .limit(500),
    ]);
    if (receipts.error || watches.error) throw new Error("home_unreadable");
    const w = (watches.data ?? []) as { deadline: string | null }[];
    return {
      totals,
      receipts: receipts.count ?? 0,
      watched: w.length,
      nextDeadline: w[0]?.deadline ?? null,
      toConfirm: lines.filter((l) => isPossible(l.status)).slice(0, 3),
    };
  });

export const answerReminderV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) =>
    z
      .object({ notificationId: z.string().uuid(), answer: z.enum(["yes", "refused", "not_yet"]) })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    requireV1();
    const { answerReminder } = await import("./wallet-v1.server");
    return answerReminder(await adminDb(), context.userId, data);
  });
