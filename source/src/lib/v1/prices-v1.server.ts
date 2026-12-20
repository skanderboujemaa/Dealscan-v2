// Relevé de prix SIMULÉ déclenché depuis l'app (V1, base locale jetable uniquement).
// Mêmes règles que le vrai relevé : réservation, un relevé par produit et par jour, plafond, puis évaluation prudente.
import { v1SimulationRefusal } from "./local-mode";
import { supabasePriceReadingStore } from "./price-reading-store.server";
import { runDailyPriceReading } from "./price-reading.server";
import type { V1Db } from "./receipts-v1.server";
import {
  isSimulatedPrice,
  SIMULATED_MAX_DAY_OFFSET,
  simulatedPriceProvider,
} from "./simulated-price-provider";

export type SimulatedReadingResult =
  | { status: "simulation_disabled" | "not_watched" | "invalid" }
  | {
      status: "done";
      day: string;
      read: boolean;
      alreadyToday: boolean;
      stopped: string | null;
      opportunity: boolean;
    };

type ItemRow = {
  id: string;
  user_id: string;
  sku: string | null;
  watches:
    { merchant_id: string; status: string } | { merchant_id: string; status: string }[] | null;
};

export async function simulatePriceReading(
  admin: V1Db,
  userId: string,
  input: { itemId: string; priceCents: number; dayOffset: number },
  env: Record<string, string | undefined>,
  now: Date = new Date(),
): Promise<SimulatedReadingResult> {
  if (v1SimulationRefusal(env)) return { status: "simulation_disabled" };
  if (
    !isSimulatedPrice(input.priceCents) ||
    !Number.isInteger(input.dayOffset) ||
    input.dayOffset < 0 ||
    input.dayOffset > SIMULATED_MAX_DAY_OFFSET
  )
    return { status: "invalid" };
  const { data, error } = await admin
    .from("receipt_items")
    .select("id,user_id,sku,watches(merchant_id,status)")
    .eq("id", input.itemId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("item_unreadable");
  const item = data as ItemRow | null;
  const watch = item ? (Array.isArray(item.watches) ? item.watches[0] : item.watches) : null;
  if (!item?.sku || !watch || watch.status !== "active") return { status: "not_watched" };

  const at = new Date(now.getTime() + input.dayOffset * 86_400_000);
  const summary = await runDailyPriceReading(
    supabasePriceReadingStore(admin),
    simulatedPriceProvider({ [item.sku]: input.priceCents }, at),
    { merchantId: watch.merchant_id, skus: [item.sku], now: at },
  );
  await admin.from("audit_log").insert({
    actor_id: userId,
    action: "price.simulated",
    entity: "receipt_item",
    entity_id: item.id,
    details: {
      day: summary.day,
      read: summary.read,
      already_today: summary.alreadyToday,
      opportunities: summary.opportunities,
    },
  });
  return {
    status: "done",
    day: summary.day,
    read: summary.read > 0,
    alreadyToday: summary.alreadyToday > 0,
    stopped: summary.stopped,
    opportunity: summary.opportunities > 0,
  };
}
