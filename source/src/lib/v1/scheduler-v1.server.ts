// Tâche quotidienne UNIQUE (V1), SIMULÉE seulement : expiration, relevé de prix simulé (un par produit et par jour,
// plafond existant), baisses possibles et leurs notifications, rappels, coupons expirés. Idempotente : la relancer
// ne crée aucun doublon (réservations par produit et par jour, clés de déduplication, statuts déjà posés).
// Chaque exécution est journalisée (scheduler_runs : début, fin, compteurs, codes d'erreur ; aucune donnée personnelle).
import { timingSafeEqual } from "node:crypto";
import { v1SimulationRefusal } from "./local-mode";
import { torontoDay } from "./price-provider";
import { supabasePriceReadingStore } from "./price-reading-store.server";
import { runDailyPriceReading } from "./price-reading.server";
import type { V1Db } from "./receipts-v1.server";
import { simulatedPriceProvider } from "./simulated-price-provider";
import { SIMULATED_DAILY_PRICES } from "./simulated-daily-prices";

export type SchedulerTrigger = "scheduler" | "manual";
export const SCHEDULER_SECRET_MIN_LENGTH = 32;
/** Une exécution « en cours » plus récente que ce délai bloque un second lancement (pas de course). */
const RUNNING_GUARD_MS = 15 * 60_000;

export type DailyCounters = {
  watchesExpired: number;
  opportunitiesExpired: number;
  merchants: number;
  skusPlanned: number;
  pricesRead: number;
  alreadyToday: number;
  noSimulatedPrice: number;
  readingsFailed: number;
  opportunities: number;
  reminders: number;
  rewardsExpired: number;
};
export type DailyResult =
  | { status: "simulation_disabled" | "already_running" }
  | {
      status: "succeeded" | "failed";
      runId: string;
      day: string;
      counters: DailyCounters;
      errors: string[];
    };

const zero = (): DailyCounters => ({
  watchesExpired: 0,
  opportunitiesExpired: 0,
  merchants: 0,
  skusPlanned: 0,
  pricesRead: 0,
  alreadyToday: 0,
  noSimulatedPrice: 0,
  readingsFailed: 0,
  opportunities: 0,
  reminders: 0,
  rewardsExpired: 0,
});

/** Planificateur activé seulement par la valeur exacte « true » (désactivé par défaut). */
export const schedulerEnabled = (env: Record<string, string | undefined>) =>
  env["DEALSCAN_SCHEDULER_ENABLED"]?.trim().toLowerCase() === "true";

export type SchedulerAuth = "ok" | "disabled" | "secret_missing" | "unauthorized";

/**
 * Appel du planificateur : désactivé par défaut ; secret lu dans l'environnement (.env.local), jamais dans le code ;
 * comparaison à temps constant. Le navigateur n'a pas ce secret.
 */
export function checkSchedulerRequest(
  env: Record<string, string | undefined>,
  authorization: string | null,
): SchedulerAuth {
  if (!schedulerEnabled(env)) return "disabled";
  const secret = env["DEALSCAN_SCHEDULER_SECRET"]?.trim() ?? "";
  if (secret.length < SCHEDULER_SECRET_MIN_LENGTH) return "secret_missing";
  const m = /^Bearer (.+)$/.exec(authorization?.trim() ?? "");
  const given = Buffer.from(m?.[1] ?? "");
  const want = Buffer.from(secret);
  return given.length === want.length && timingSafeEqual(given, want) ? "ok" : "unauthorized";
}

type WatchRow = {
  merchant_id: string;
  receipt_items: { sku: string | null } | { sku: string | null }[] | null;
};
const one = <T>(v: T | T[] | null | undefined): T | null =>
  Array.isArray(v) ? (v[0] ?? null) : (v ?? null);

/** La tâche. `now` peut être décalé par l'outil de test (simulation seulement). */
export async function runDailyTask(
  admin: V1Db,
  env: Record<string, string | undefined>,
  trigger: SchedulerTrigger,
  now: Date = new Date(),
): Promise<DailyResult> {
  if (v1SimulationRefusal(env)) return { status: "simulation_disabled" };
  const day = torontoDay(now);
  const { data: running, error: runningError } = await admin
    .from("scheduler_runs")
    .select("id")
    .eq("status", "running")
    .gte("started_at", new Date(Date.now() - RUNNING_GUARD_MS).toISOString())
    .limit(1);
  if (runningError) throw new Error("scheduler_log_unreadable");
  if ((running ?? []).length) return { status: "already_running" };
  const { data: run, error: runError } = await admin
    .from("scheduler_runs")
    .insert({ task: "daily", trigger, day })
    .select("id")
    .single();
  if (runError || !run) throw new Error("scheduler_log_not_written");
  const runId = (run as { id: string }).id;
  const counters = zero();
  const errors: string[] = [];
  const step = async (code: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch {
      errors.push(code); // un code stable seulement, jamais un message brut ni une donnée personnelle
    }
  };

  // 1. Expiration à la fin de la fenêtre de politique (avant le relevé : une surveillance expirée n'est plus relevée).
  await step("expire_failed", async () => {
    const { data, error } = await admin.rpc("v1_expire_after_deadline", { p_today: day });
    if (error) throw error;
    const d = (data ?? {}) as { watches?: number; opportunities?: number };
    counters.watchesExpired = d.watches ?? 0;
    counters.opportunitiesExpired = d.opportunities ?? 0;
  });

  // 2. Relevé de prix SIMULÉ : produits surveillés, regroupés par enseigne ; un relevé par produit et par jour.
  await step("prices_failed", async () => {
    const { data, error } = await admin
      .from("watches")
      .select("merchant_id,receipt_items(sku)")
      .eq("status", "active")
      .limit(5000);
    if (error) throw error;
    const byMerchant = new Map<string, Set<string>>();
    for (const w of (data ?? []) as unknown as WatchRow[]) {
      const sku = one(w.receipt_items)?.sku;
      if (!sku) continue;
      byMerchant.set(w.merchant_id, (byMerchant.get(w.merchant_id) ?? new Set()).add(sku));
    }
    counters.merchants = byMerchant.size;
    for (const [merchantId, skus] of byMerchant) {
      const summary = await runDailyPriceReading(
        supabasePriceReadingStore(admin),
        simulatedPriceProvider(SIMULATED_DAILY_PRICES, now),
        { merchantId, skus: [...skus], now },
      );
      counters.skusPlanned += summary.planned;
      counters.pricesRead += summary.read;
      counters.alreadyToday += summary.alreadyToday;
      counters.readingsFailed += summary.failed;
      counters.noSimulatedPrice += summary.rejected.filter(
        (r) => r.reason === "no_simulated_price",
      ).length;
      counters.opportunities += summary.opportunities;
      if (summary.stopped) errors.push(`prices_stopped_${summary.stopped}`);
    }
  });

  // 3. Rappels (1 jour après la baisse possible ; 3 jours après « Pas encore ») et 4. coupons expirés, par utilisateur.
  await step("reminders_failed", async () => {
    const { data, error } = await admin
      .from("opportunities")
      .select("user_id")
      .in("status", ["to_confirm", "eligible", "claim_in_progress"])
      .limit(5000);
    if (error) throw error;
    for (const u of new Set(((data ?? []) as { user_id: string }[]).map((r) => r.user_id))) {
      const { data: n, error: e } = await admin.rpc("v1_refund_reminders", { p_user: u });
      if (e) throw e;
      counters.reminders += typeof n === "number" ? n : 0;
    }
  });
  await step("rewards_failed", async () => {
    const { data, error } = await admin
      .from("protection_rewards")
      .select("user_id")
      .eq("status", "available")
      .not("expires_on", "is", null)
      .limit(5000);
    if (error) throw error;
    for (const u of new Set(((data ?? []) as { user_id: string }[]).map((r) => r.user_id))) {
      const { data: n, error: e } = await admin.rpc("v1_expire_rewards", { p_user: u });
      if (e) throw e;
      counters.rewardsExpired += typeof n === "number" ? n : 0;
    }
  });

  const status = errors.length ? "failed" : "succeeded";
  const { error: endError } = await admin
    .from("scheduler_runs")
    .update({ status, counters, errors, finished_at: new Date().toISOString() })
    .eq("id", runId);
  if (endError) throw new Error("scheduler_log_not_written");
  return { status, runId, day, counters, errors };
}
