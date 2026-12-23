// Price Protect SIMULÉ — opérations serveur. Toute écriture passe par les fonctions SQL de 0009 (une transaction
// chacune, service_role). Refusé hors base locale de simulation.
import { v1SimulationRefusal } from "./local-mode";
import { torontoDay } from "./price-provider";
import {
  PROTECT_EVENT_SELECT,
  toEvent,
  type ProtectChoice,
  type ProtectEvent,
  type SimulateProtectStatus,
} from "./protect-v1";
import type { V1Db } from "./receipts-v1.server";
import { SIMULATED_MAX_DAY_OFFSET } from "./simulated-price-provider";

export type { SimulateProtectStatus } from "./protect-v1";

export async function simulatePriceProtect(
  admin: V1Db,
  userId: string,
  input: { itemId: string; dayOffset: number },
  env: Record<string, string | undefined>,
  now = new Date(),
): Promise<{ status: SimulateProtectStatus; eventId: string | null }> {
  if (v1SimulationRefusal(env)) return { status: "simulation_disabled", eventId: null };
  if (
    !Number.isInteger(input.dayOffset) ||
    input.dayOffset < 0 ||
    input.dayOffset > SIMULATED_MAX_DAY_OFFSET
  )
    return { status: "invalid", eventId: null };
  const today = torontoDay(new Date(now.getTime() + input.dayOffset * 86_400_000));
  const { data, error } = await admin.rpc("v1_simulate_price_protect", {
    p_user: userId,
    p_item: input.itemId,
    p_today: today,
  });
  if (error) throw new Error("protect_not_simulated");
  const r = data as { status?: SimulateProtectStatus; event_id?: string } | null;
  return { status: r?.status ?? "unknown_item", eventId: r?.event_id ?? null };
}

export type ChooseStatus =
  | "saved"
  | "unchanged"
  | "already_chosen"
  | "unknown_event"
  | "invalid_choice"
  | "simulation_disabled";
export async function chooseProtect(
  admin: V1Db,
  userId: string,
  input: { eventId: string; choice: ProtectChoice },
  env: Record<string, string | undefined>,
): Promise<{ status: ChooseStatus; rewardId: string | null }> {
  if (v1SimulationRefusal(env)) return { status: "simulation_disabled", rewardId: null };
  const { data, error } = await admin.rpc("v1_choose_protect", {
    p_user: userId,
    p_event: input.eventId,
    p_choice: input.choice,
  });
  if (error) throw new Error("choice_not_saved");
  const r = data as { status?: ChooseStatus; reward_id?: string | null } | null;
  return { status: r?.status ?? "unknown_event", rewardId: r?.reward_id ?? null };
}

export type MarkUsedStatus =
  "saved" | "unchanged" | "expired" | "unknown_reward" | "simulation_disabled";
export async function markRewardUsed(
  admin: V1Db,
  userId: string,
  rewardId: string,
  env: Record<string, string | undefined>,
): Promise<MarkUsedStatus> {
  if (v1SimulationRefusal(env)) return "simulation_disabled";
  const { data, error } = await admin.rpc("v1_mark_reward_used", {
    p_user: userId,
    p_reward: rewardId,
  });
  if (error) throw new Error("reward_not_saved");
  return (data as MarkUsedStatus | null) ?? "unknown_reward";
}

/** Baisses et coupons de la cliente. Les coupons expirés passent d'abord à « expiré » (ouverture de l'app). */
export async function listMyProtect(
  db: V1Db,
  admin: V1Db,
  userId: string,
): Promise<ProtectEvent[]> {
  const exp = await admin.rpc("v1_expire_rewards", { p_user: userId });
  if (exp.error) console.warn("expire_rewards_failed");
  const { data, error } = await db
    .from("protection_events")
    .select(PROTECT_EVENT_SELECT)
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw new Error("protect_unreadable");
  return ((data ?? []) as unknown as Record<string, unknown>[])
    .map(toEvent)
    .filter((e): e is ProtectEvent => e !== null);
}

export async function getMyProtectEvent(db: V1Db, admin: V1Db, userId: string, eventId: string) {
  const exp = await admin.rpc("v1_expire_rewards", { p_user: userId });
  if (exp.error) console.warn("expire_rewards_failed");
  const { data, error } = await db
    .from("protection_events")
    .select(PROTECT_EVENT_SELECT)
    .eq("id", eventId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("protect_unreadable");
  return data ? toEvent(data as unknown as Record<string, unknown>) : null;
}
