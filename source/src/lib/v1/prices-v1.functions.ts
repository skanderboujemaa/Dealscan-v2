// Fonctions serveur V1 : relevé de prix simulé (local uniquement) et notifications traduites.
// Le navigateur n'envoie qu'un identifiant de ligne, un prix fictif et un décalage de jour ; le serveur décide du reste.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireV1Consent } from "./consent-middleware";
import { dataModel } from "./app-mode";
import { toV1Notification, V1_NOTIFICATION_SELECT, type V1Notification } from "./notifications-v1";
import type { V1Db } from "./receipts-v1.server";
import {
  SIMULATED_MAX_DAY_OFFSET,
  SIMULATED_PRICE_MAX_CENTS,
  SIMULATED_PRICE_MIN_CENTS,
} from "./simulated-price-provider";

function requireV1() {
  if (dataModel(process.env) !== "v1") throw new Error("v1_disabled");
}
const adminDb = async () =>
  (await import("@/integrations/supabase/client.server")).supabaseAdmin as unknown as V1Db;

const simulateInput = z.object({
  itemId: z.string().uuid(),
  priceCents: z.number().int().min(SIMULATED_PRICE_MIN_CENTS).max(SIMULATED_PRICE_MAX_CENTS),
  dayOffset: z.number().int().min(0).max(SIMULATED_MAX_DAY_OFFSET),
});

/**
 * Outil de test : « Lancer la tâche maintenant » (tâche quotidienne SIMULÉE). Simulation locale seulement ;
 * le décalage de jour permet de rejouer un autre jour (expiration). Aucun appel externe.
 * AVANT LE LANCEMENT : réserver à l'admin (requireAdmin) ; aujourd'hui ouvert à tout compte local.
 */
export const runDailyTaskNowV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) =>
    z.object({ dayOffset: z.number().int().min(0).max(SIMULATED_MAX_DAY_OFFSET) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    requireV1();
    const { runDailyTask } = await import("./scheduler-v1.server");
    const result = await runDailyTask(
      await adminDb(),
      process.env,
      "manual",
      new Date(Date.now() + data.dayOffset * 86_400_000),
    );
    await (await adminDb()).from("audit_log").insert({
      actor_id: context.userId,
      action: "scheduler.manual_run",
      entity: "scheduler",
      entity_id: "runId" in result ? result.runId : null,
      details: { status: result.status, day_offset: data.dayOffset },
    });
    return result;
  });

/** Relevé de prix simulé pour une ligne surveillée du client (refusé hors base locale). */
export const simulatePriceReadingV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) => simulateInput.parse(d))
  .handler(async ({ data, context }) => {
    requireV1();
    const { simulatePriceReading } = await import("./prices-v1.server");
    return simulatePriceReading(await adminDb(), context.userId, data, process.env);
  });

/** Lecture sous RLS : le client ne voit que ses notifications. */
export const listMyNotificationsV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .handler(async ({ context }) => {
    requireV1();
    // Rappels dus (« Avez-vous obtenu votre remboursement ? »), créés quand le client ouvre l'app ;
    // heure de la base, aucun planificateur. Un échec n'empêche pas la lecture.
    const reminders = await (
      await adminDb()
    ).rpc("v1_refund_reminders", { p_user: context.userId });
    if (reminders.error) console.warn("refund_reminders_failed");
    const db = context.supabase as unknown as V1Db;
    const { data, error } = await db
      .from("notifications")
      .select(V1_NOTIFICATION_SELECT)
      .eq("user_id", context.userId)
      .lte("due_at", new Date().toISOString())
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw new Error("notifications_unreadable");
    const items = ((data ?? []) as unknown as Parameters<typeof toV1Notification>[0][])
      .map(toV1Notification)
      .filter((n): n is V1Notification => n !== null);
    return { items, unread: items.filter((n) => !n.read).length };
  });

/** Écriture par le serveur, limitée aux notifications du client. */
export const markNotificationReadV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    requireV1();
    const { error } = await (
      await adminDb()
    )
      .from("notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("id", data.id)
      .eq("user_id", context.userId)
      .is("read_at", null);
    if (error) throw new Error("notification_not_updated");
    return { status: "read" as const };
  });
