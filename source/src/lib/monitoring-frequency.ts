/**
 * Monitoring frequency (pure, no I/O, never calls a provider).
 *
 * Rules (V2 phase 2.2):
 * - one reading per day by default;
 * - more only when justified: deadline close, product bought by many users, variable source;
 * - never more than 6 readings per day (HARD_MAX_PER_DAY); the ceiling is configurable below that
 *   in engine_controls.monitoring_frequency (migration 0034), never above;
 * - only the store where the purchase was made is watched (same merchant; same store unless the
 *   merchant prices nationally);
 * - an unknown fact (null) never raises the frequency;
 * - no reading is planned at or after the deadline.
 *
 * Readings fall on a fixed grid of 6 slots per day (every 4 h from the daily window start, 06:00
 * Montréal). A frequency of n readings uses every (6 / n)-th slot, so n is 1, 2, 3 or 6 and a change
 * of frequency during the day never plans the same slot twice. Slot 0 keeps the daily cycle key
 * (YYYY-MM-DD) used by the existing daily queue.
 */
import { refreshWindowStart } from "./search-provider";
import { sameStore } from "./ident/decision-core";

export const HARD_MAX_PER_DAY = 6;
export const SLOT_MS = (24 * 3_600_000) / HARD_MAX_PER_DAY;
const DAY_MS = 86_400_000;
const ALLOWED = [1, 2, 3, 6] as const;
export type PerDay = (typeof ALLOWED)[number];

export type FrequencyReason = "default" | "deadline_close" | "deadline_last_day" | "heavily_bought" | "variable_source";

export interface FrequencyConfig {
  /** Readings per day with no justification. */
  default_per_day: number;
  /** Configurable ceiling, never above HARD_MAX_PER_DAY. */
  max_per_day: number;
  /** Deadline within this many days → deadline_per_day. */
  deadline_days: number;
  deadline_per_day: number;
  /** Last 24 h before the deadline → the ceiling. */
  last_day_uses_max: boolean;
  /** At least this many distinct buyers on the same observation context → heavily_bought_per_day. */
  heavy_buyers: number;
  heavily_bought_per_day: number;
  /** At least this many price changes over variable_window_days → variable_per_day. */
  variable_changes: number;
  variable_window_days: number;
  variable_per_day: number;
}

/** Defaults; the owner can change them without code in engine_controls.monitoring_frequency. */
export const DEFAULT_FREQUENCY: FrequencyConfig = {
  default_per_day: 1,
  max_per_day: HARD_MAX_PER_DAY,
  deadline_days: 3,
  deadline_per_day: 3,
  last_day_uses_max: true,
  heavy_buyers: 5,
  heavily_bought_per_day: 2,
  variable_changes: 3,
  variable_window_days: 7,
  variable_per_day: 3,
};

const int = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : fallback;

/** Reads the stored settings; anything invalid falls back to the default, nothing can exceed 6 per day. */
export function frequencyConfig(details: unknown): FrequencyConfig {
  const d = (details && typeof details === "object" ? details : {}) as Record<string, unknown>;
  const max = int(d["max_per_day"], 1, HARD_MAX_PER_DAY, DEFAULT_FREQUENCY.max_per_day);
  const level = (k: keyof FrequencyConfig) => Math.min(max, int(d[k], 1, HARD_MAX_PER_DAY, DEFAULT_FREQUENCY[k] as number));
  return {
    default_per_day: level("default_per_day"),
    max_per_day: max,
    deadline_days: int(d["deadline_days"], 1, 365, DEFAULT_FREQUENCY.deadline_days),
    deadline_per_day: level("deadline_per_day"),
    last_day_uses_max: typeof d["last_day_uses_max"] === "boolean" ? d["last_day_uses_max"] : DEFAULT_FREQUENCY.last_day_uses_max,
    heavy_buyers: int(d["heavy_buyers"], 2, 1_000_000, DEFAULT_FREQUENCY.heavy_buyers),
    heavily_bought_per_day: level("heavily_bought_per_day"),
    variable_changes: int(d["variable_changes"], 1, 1000, DEFAULT_FREQUENCY.variable_changes),
    variable_window_days: int(d["variable_window_days"], 1, 90, DEFAULT_FREQUENCY.variable_window_days),
    variable_per_day: level("variable_per_day"),
  };
}

/** Largest grid frequency (1, 2, 3 or 6) not above n. */
export function gridPerDay(n: number): PerDay {
  return [...ALLOWED].reverse().find((a) => a <= n) ?? 1;
}

export interface FrequencyFacts {
  now: number;
  /** Policy deadline for this purchase (ms); null = unknown. */
  deadline: number | null;
  /** Distinct buyers watching the same observation context; null = unknown. */
  buyers: number | null;
  /** Price changes seen on this context over the configured window; null = unknown. */
  priceChanges: number | null;
}

export type FrequencyDecision = { perDay: PerDay; reasons: FrequencyReason[] } | { perDay: 0; reasons: ["expired"] };

/** Readings per day for one watch. Unknown facts never justify more readings. */
export function readingsPerDay(f: FrequencyFacts, cfg: FrequencyConfig = DEFAULT_FREQUENCY): FrequencyDecision {
  if (!Number.isFinite(f.now)) throw new Error("invalid now");
  if (f.deadline != null && f.deadline <= f.now) return { perDay: 0, reasons: ["expired"] };
  const levels: [FrequencyReason, number][] = [];
  if (f.deadline != null) {
    const left = f.deadline - f.now;
    if (cfg.last_day_uses_max && left <= DAY_MS) levels.push(["deadline_last_day", cfg.max_per_day]);
    else if (left <= cfg.deadline_days * DAY_MS) levels.push(["deadline_close", cfg.deadline_per_day]);
  }
  if (f.buyers != null && f.buyers >= cfg.heavy_buyers) levels.push(["heavily_bought", cfg.heavily_bought_per_day]);
  if (f.priceChanges != null && f.priceChanges >= cfg.variable_changes) levels.push(["variable_source", cfg.variable_per_day]);
  const best = Math.max(cfg.default_per_day, ...levels.map(([, n]) => n));
  const perDay = gridPerDay(Math.min(best, cfg.max_per_day, HARD_MAX_PER_DAY));
  const base = gridPerDay(Math.min(cfg.default_per_day, cfg.max_per_day));
  const reasons = levels.filter(([, n]) => gridPerDay(Math.min(n, cfg.max_per_day)) > base).map(([r]) => r);
  return { perDay, reasons: reasons.length ? reasons : ["default"] };
}

/** Grid slot (0–5) of an instant, and the start of its daily window. */
export function slotOf(at: number, dayStart: (d: Date) => Date = refreshWindowStart) {
  const start = dayStart(new Date(at)).getTime();
  return { start, index: Math.min(HARD_MAX_PER_DAY - 1, Math.floor((at - start) / SLOT_MS)) };
}

/** Queue cycle key of a slot: the daily key for slot 0 (compatible with the daily queue), `day#i` otherwise. */
export function cycleKey(start: number, index: number): string {
  const day = new Date(start).toISOString().slice(0, 10);
  return index === 0 ? day : `${day}#${index}`;
}

const usesSlot = (perDay: PerDay, index: number) => index % (HARD_MAX_PER_DAY / perDay) === 0;

/** Cycle due now for this frequency, or null when the current slot is not one of its readings or is past the deadline. */
export function dueCycle(now: number, perDay: PerDay | 0, deadline: number | null, dayStart?: (d: Date) => Date): string | null {
  if (perDay === 0) return null;
  const { start, index } = slotOf(now, dayStart);
  const slotAt = start + index * SLOT_MS;
  if (!usesSlot(perDay, index) || (deadline != null && slotAt >= deadline)) return null;
  return cycleKey(start, index);
}

/** Next planned reading strictly after `now`, or null when none remains before the deadline. */
export function nextReadingAt(now: number, perDay: PerDay | 0, deadline: number | null, dayStart?: (d: Date) => Date): number | null {
  if (perDay === 0) return null;
  const { start, index } = slotOf(now, dayStart);
  for (let i = index + 1; i <= index + HARD_MAX_PER_DAY * 2; i++) {
    const at = start + i * SLOT_MS;
    if (deadline != null && at >= deadline) return null;
    if (usesSlot(perDay, i % HARD_MAX_PER_DAY)) return at;
  }
  return null;
}

// ---- Planning: one reading per observation context and slot, purchase store only ----

export interface PurchaseScope {
  merchantId: string;
  /** Store number printed on the receipt; null = unknown. */
  store: string | null;
}
export interface ObservationContext {
  key: string;
  merchantId: string;
  /** "local": one store; "national": the merchant prices every store alike (confirmed in pricing_scope). */
  scope: "local" | "national";
  store: string | null;
}
export interface WatchToPlan {
  watchId: string;
  purchase: PurchaseScope;
  context: ObservationContext;
  deadline: number | null;
  priceChanges: number | null;
}

export type ScopeRefusal = "other_merchant" | "other_store" | "store_unknown";

/** Only the merchant, and for a local price the very store, where the purchase was made. */
export function purchaseStoreOnly(p: PurchaseScope, c: ObservationContext): ScopeRefusal | null {
  if (p.merchantId !== c.merchantId) return "other_merchant";
  if (c.scope === "national") return null;
  if (p.store == null || c.store == null) return "store_unknown";
  return sameStore(p.store, c.store) ? null : "other_store";
}

export interface PlannedReading {
  cycle: string;
  contextKey: string;
  perDay: PerDay;
  reasons: FrequencyReason[];
  watchIds: string[];
}

/**
 * Readings due now. Watches sharing a context share one reading; its frequency is the highest
 * justified frequency among them, and buyers = number of distinct watches on the context.
 * A watch outside the purchase store is refused, never planned.
 */
export function planReadings(watches: WatchToPlan[], now: number, cfg: FrequencyConfig = DEFAULT_FREQUENCY, dayStart?: (d: Date) => Date) {
  const refused: { watchId: string; reason: ScopeRefusal }[] = [];
  const byContext = new Map<string, WatchToPlan[]>();
  for (const w of watches) {
    const reason = purchaseStoreOnly(w.purchase, w.context);
    if (reason) refused.push({ watchId: w.watchId, reason });
    else byContext.set(w.context.key, [...(byContext.get(w.context.key) ?? []), w]);
  }
  const due: PlannedReading[] = [];
  for (const [contextKey, list] of byContext) {
    const buyers = new Set(list.map((w) => w.watchId)).size;
    const live = list.map((w) => ({ w, d: readingsPerDay({ now, deadline: w.deadline, buyers, priceChanges: w.priceChanges }, cfg) })).filter((x) => x.d.perDay > 0);
    if (!live.length) continue;
    const top = live.reduce((a, b) => (b.d.perDay > a.d.perDay ? b : a));
    const perDay = top.d.perDay as PerDay;
    // The slot must still be before the deadline of at least one watch it serves.
    const served = live.filter(({ w }) => dueCycle(now, perDay, w.deadline, dayStart) !== null);
    const cycle = dueCycle(now, perDay, null, dayStart);
    if (!cycle || !served.length) continue;
    due.push({ cycle, contextKey, perDay, reasons: top.d.reasons as FrequencyReason[], watchIds: served.map(({ w }) => w.watchId) });
  }
  return { due, refused };
}
