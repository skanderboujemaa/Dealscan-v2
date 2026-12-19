/** File des relevés de prix : règles pures partagées par la base (claim_price_collection_tasks) et par les tests.
 * Une tâche par contexte commercial et par cycle ; la concurrence et les crédits sont réservés au moment où la tâche est prise. */

export type TaskStatus = "queued" | "running" | "retry" | "done" | "failed" | "blocked_budget" | "expired" | "uncertain";
export type CollectionTask = { id: string; cycle: string; collectionKey: string; provider: string; gtin: string; store: string | null; itemId: string; cost: number; status: TaskStatus;
  attempts: number; maxAttempts: number; runAfter: number; leaseOwner: string | null; leaseExpiresAt: number | null; outcome: string | null; creditsSpent: number | null; durationMs: number | null };

export type ProviderCap = { key: string; /** Sait relever le prix d'un magasin précis. */ localized: boolean; cost: number; /** Crédits encore disponibles pour ce cycle. */ credits: number | null; canLocate: (store: string | null) => boolean };

/** Fournisseur d'un relevé : le premier qui peut répondre au contexte demandé et le financer. Un fournisseur qui ne sait pas
 * localiser n'est retenu pour un prix local qu'à défaut, et son relevé est alors marqué indicatif (jamais un prix du magasin). */
export function chooseProvider(ctx: { scope: "local" | "national"; store: string | null }, providers: ProviderCap[], allowIndicative = true) {
  const funded = (p: ProviderCap) => p.credits != null && p.credits >= p.cost;
  const exact = providers.find((p) => funded(p) && (ctx.scope === "national" || (p.localized && p.canLocate(ctx.store))));
  if (exact) return { provider: exact.key, cost: exact.cost, indicative: false };
  const fallback = allowIndicative ? providers.find((p) => funded(p) && !p.localized) : undefined;
  if (fallback) return { provider: fallback.key, cost: fallback.cost, indicative: true };
  // Aucun fournisseur financé : la tâche est tout de même créée chez le fournisseur exact, où elle apparaîtra bloquée faute de crédits.
  const unfunded = providers.find((p) => ctx.scope === "national" || (p.localized && p.canLocate(ctx.store))) ?? (allowIndicative ? providers.find((p) => !p.localized) : undefined);
  return unfunded ? { provider: unfunded.key, cost: unfunded.cost, indicative: !(ctx.scope === "national" || unfunded.localized) } : null;
}

/** Erreur du fournisseur : limite de débit (à reprendre plus tard, sans compter contre le produit), clé refusée, ou échec. */
export function classifyFailure(error: unknown): "rate_limited" | "key_refused" | "failed" {
  const m = error instanceof Error ? error.message : String(error);
  return /HTTP 429\b/.test(m) ? "rate_limited" : /HTTP 40[13]\b/.test(m) ? "key_refused" : "failed";
}
/** Attente avant reprise : 1, 2, 4… minutes, plafonnée à 15. */
export const backoffMs = (attempt: number) => Math.min(15, 2 ** Math.max(0, attempt - 1)) * 60_000;

export type TaskResult = { status: "done" | "retry" | "failed"; outcome: string; creditsSpent: number; durationMs: number; runAfter?: number; error?: string; result?: unknown; refund429?: boolean };
export type QueuePort = {
  claim: (worker: string, provider: string, limit: number) => Promise<CollectionTask[]>;
  complete: (task: CollectionTask, result: TaskResult) => Promise<void>;
};

/** Issue d'une tentative. Une limite de débit ne consomme pas de tentative ; un échec est repris jusqu'au nombre de tentatives prévu. */
export function settle(task: CollectionTask, run: { ok: true; outcome: string; credits: number; ms: number; result?: unknown } | { ok: false; error: unknown; ms: number }, now: number): TaskResult {
  if (run.ok) return { status: "done", outcome: run.outcome, creditsSpent: run.credits, durationMs: run.ms, result: run.result };
  const kind = classifyFailure(run.error);
  const error = run.error instanceof Error ? run.error.message.slice(0, 200) : "Erreur inconnue";
  if (kind === "rate_limited") return { status: "retry", outcome: "rate_limited", creditsSpent: 0, durationMs: run.ms, runAfter: now + backoffMs(task.attempts), error, refund429: true };
  if (kind === "key_refused") return { status: "retry", outcome: "key_refused", creditsSpent: 0, durationMs: run.ms, runAfter: now + backoffMs(4), error, refund429: true };
  return task.attempts >= task.maxAttempts ? { status: "failed", outcome: "failed", creditsSpent: 0, durationMs: run.ms, error }
    : { status: "retry", outcome: "retry", creditsSpent: 0, durationMs: run.ms, runAfter: now + backoffMs(task.attempts), error };
}

/** Boucle d'un worker : prend une tâche, l'exécute, la clôt, et recommence tant qu'il reste du temps. Utilisée en production et dans les tests. */
export async function processTasks(port: QueuePort, worker: string, providers: string[], exec: (task: CollectionTask) => Promise<{ outcome: string; credits: number; ms: number; result?: unknown }>,
  opts: { budgetMs?: number; maxTasks?: number; now?: () => number } = {}) {
  const now = opts.now ?? Date.now; const started = now();
  const summary = { done: 0, retried: 0, failed: 0, credits: 0, stop: "empty" as "empty" | "time_budget" | "max_tasks" | "key_refused" };
  for (const provider of providers) {
    while (true) {
      if (summary.done + summary.retried + summary.failed >= (opts.maxTasks ?? 50)) { summary.stop = "max_tasks"; return summary; }
      if (now() - started >= (opts.budgetMs ?? 75_000)) { summary.stop = "time_budget"; return summary; }
      const [task] = await port.claim(worker, provider, 1);
      if (!task) break;
      const t0 = now();
      const result = await exec(task).then((r) => settle(task, { ok: true, ...r }, now()), (error: unknown) => settle(task, { ok: false, error, ms: now() - t0 }, now()));
      await port.complete(task, result);
      summary.credits += result.creditsSpent;
      if (result.status === "done") summary.done++; else if (result.status === "failed") summary.failed++; else summary.retried++;
      // Limite de débit ou clé refusée : ce fournisseur est laissé tranquille jusqu'au prochain passage.
      if (result.outcome === "rate_limited" || result.outcome === "key_refused") break;
    }
  }
  return summary;
}

/** File en mémoire aux mêmes règles que la base : unicité par cycle et contexte, concurrence et crédits réservés à la prise, verrous à expiration. */
export class MemoryQueue implements QueuePort {
  tasks: CollectionTask[] = [];
  calls = 0;
  constructor(public caps: Record<string, { concurrency: number; credits: number | null }>, private now: () => number = Date.now, private leaseMs = 150_000) {}
  plan(rows: { cycle: string; collectionKey: string; provider: string; gtin: string; store: string | null; itemId: string; cost: number }[]) {
    let created = 0;
    for (const r of rows) {
      if (this.tasks.some((t) => t.cycle === r.cycle && t.collectionKey === r.collectionKey)) continue;
      this.tasks.push({ ...r, id: `t${this.tasks.length + 1}`, status: "queued", attempts: 0, maxAttempts: 3, runAfter: 0, leaseOwner: null, leaseExpiresAt: null, outcome: null, creditsSpent: null, durationMs: null });
      created++;
    }
    return created;
  }
  async claim(worker: string, provider: string, limit: number) {
    const now = this.now(); const cap = this.caps[provider];
    if (!cap) return [];
    for (const t of this.tasks) if (t.provider === provider && t.status === "running" && (t.leaseExpiresAt ?? 0) < now) {
      // Appel peut-être parti et facturé sans réponse enregistrée : résultat incertain, jamais relancé à l'aveugle dans le cycle.
      t.status = "uncertain"; t.outcome = "result_unknown"; t.leaseOwner = null; t.leaseExpiresAt = null;
    }
    const mine = this.tasks.filter((t) => t.provider === provider);
    let running = mine.filter((t) => t.status === "running").length;
    let reserved = mine.filter((t) => t.status === "running").reduce((n, t) => n + t.cost, 0);
    const out: CollectionTask[] = [];
    for (const t of mine) {
      if (out.length >= limit || running >= cap.concurrency) break;
      if (!["queued", "retry", "blocked_budget"].includes(t.status) || t.runAfter > now) continue;
      if (cap.credits == null || reserved + t.cost > cap.credits) { t.status = "blocked_budget"; t.outcome = "insufficient_credits"; continue; }
      t.status = "running"; t.attempts++; t.leaseOwner = worker; t.leaseExpiresAt = now + this.leaseMs;
      running++; reserved += t.cost; out.push({ ...t });
    }
    return out;
  }
  async complete(task: CollectionTask, r: TaskResult) {
    const t = this.tasks.find((x) => x.id === task.id);
    // Une tâche reprise par un autre worker après expiration du verrou n'est pas close par l'ancien.
    if (!t || t.status !== "running" || t.leaseOwner !== task.leaseOwner) return;
    const cap = this.caps[t.provider];
    if (cap && cap.credits != null) cap.credits = Math.max(0, cap.credits - r.creditsSpent);
    t.status = r.status; t.outcome = r.outcome; t.creditsSpent = r.creditsSpent; t.durationMs = r.durationMs; t.leaseOwner = null; t.leaseExpiresAt = null;
    if (r.refund429) t.attempts = Math.max(0, t.attempts - 1);
    if (r.runAfter != null) t.runAfter = r.runAfter;
  }
}
