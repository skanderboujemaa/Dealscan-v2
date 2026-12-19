/** Test de charge LOGICIEL de la file des relevés : fournisseur simulé, horloge virtuelle, aucune base ni réseau.
 * Il exécute la vraie boucle de worker (processTasks/settle) sur une file indexée aux mêmes règles que MemoryQueue et que la base
 * (unicité par contexte, concurrence et crédits réservés à la prise, verrou à expiration, résultat incertain jamais relancé).
 * Ce n'est pas un test d'infrastructure : ni PostgreSQL, ni le planificateur, ni un fournisseur réel ne sont sollicités. */
import { processTasks, type CollectionTask, type QueuePort, type TaskResult } from "../../lib/price-queue";

class Heap<T> {
  private a: { k: number; v: T }[] = [];
  get size() { return this.a.length; }
  peek() { return this.a[0]?.k ?? null; }
  push(k: number, v: T) { const a = this.a; a.push({ k, v }); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p]!.k <= a[i]!.k) break; [a[p], a[i]] = [a[i]!, a[p]!]; i = p; } }
  pop(): T | undefined { const a = this.a; const top = a[0]; const last = a.pop(); if (a.length && last) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i;
    if (l < a.length && a[l]!.k < a[m]!.k) m = l; if (r < a.length && a[r]!.k < a[m]!.k) m = r; if (m === i) break; [a[m], a[i]] = [a[i]!, a[m]!]; i = m; } } return top?.v; }
}
class Clock { t = 0; private timers = new Heap<() => void>();
  sleep(ms: number) { return new Promise<void>((r) => this.timers.push(this.t + ms, r)); }
  next() { const at = this.timers.peek(); const fn = this.timers.pop(); if (at == null || !fn) return false; this.t = Math.max(this.t, at); fn(); return true; } }

export class IndexedQueue implements QueuePort {
  byKey = new Map<string, CollectionTask>(); private ready: CollectionTask[] = []; private head = 0; private delayed = new Heap<CollectionTask>(); private running = new Map<string, CollectionTask>(); private reserved = 0;
  stats = { duplicatesRejected: 0, claims: 0, emptyClaims: 0, maxRunning: 0, staleCompletes: 0, assumedBilled: 0 };
  constructor(public cap: { concurrency: number; credits: number | null }, private now: () => number, private leaseMs = 150_000) {}
  plan(key: string, cost: number) {
    if (this.byKey.has(key)) { this.stats.duplicatesRejected++; return; }
    const t: CollectionTask = { id: String(this.byKey.size), cycle: "sim", collectionKey: key, provider: "sim", gtin: key, store: null, itemId: key, cost, status: "queued", attempts: 0, maxAttempts: 3, runAfter: 0, leaseOwner: null, leaseExpiresAt: null, outcome: null, creditsSpent: null, durationMs: null };
    this.byKey.set(key, t); this.ready.push(t);
  }
  get readyCount() { return this.ready.length - this.head; }
  nextWake() { let w = this.delayed.peek(); for (const t of this.running.values()) w = w == null ? t.leaseExpiresAt : Math.min(w, t.leaseExpiresAt ?? w); return w; }
  async claim(worker: string, _provider: string, limit: number) {
    const now = this.now(); this.stats.claims++;
    for (const t of [...this.running.values()]) if ((t.leaseExpiresAt ?? 0) < now) {
      // Verrou expiré : l'appel a pu partir et être facturé. Résultat incertain, crédit supposé facturé, jamais relancé dans le cycle.
      t.status = "uncertain"; t.outcome = "result_unknown"; t.leaseOwner = null; this.running.delete(t.id); this.reserved -= t.cost; this.stats.assumedBilled += t.cost;
      if (this.cap.credits != null) this.cap.credits = Math.max(0, this.cap.credits - t.cost);
    }
    while (this.delayed.size && (this.delayed.peek() ?? Infinity) <= now) this.ready.push(this.delayed.pop()!);
    const out: CollectionTask[] = [];
    while (out.length < limit && this.running.size < this.cap.concurrency && this.head < this.ready.length) {
      const t = this.ready[this.head]!;
      if (this.cap.credits == null || this.reserved + t.cost > this.cap.credits) { t.status = "blocked_budget"; t.outcome = "insufficient_credits"; break; }
      this.head++; t.status = "running"; t.attempts++; t.leaseOwner = worker; t.leaseExpiresAt = now + this.leaseMs; this.running.set(t.id, t); this.reserved += t.cost; out.push({ ...t });
    }
    this.stats.maxRunning = Math.max(this.stats.maxRunning, this.running.size);
    if (!out.length) this.stats.emptyClaims++;
    return out;
  }
  async complete(task: CollectionTask, r: TaskResult) {
    const t = this.running.get(task.id);
    if (!t || t.leaseOwner !== task.leaseOwner || t.attempts !== task.attempts) { this.stats.staleCompletes++; return; }
    this.running.delete(t.id); this.reserved -= t.cost;
    if (this.cap.credits != null) this.cap.credits = Math.max(0, this.cap.credits - r.creditsSpent);
    t.status = r.status; t.outcome = r.outcome; t.creditsSpent = (t.creditsSpent ?? 0) + r.creditsSpent; t.durationMs = r.durationMs; t.leaseOwner = null; t.leaseExpiresAt = null;
    if (r.refund429) t.attempts = Math.max(0, t.attempts - 1);
    if (r.status === "retry") { t.runAfter = r.runAfter ?? this.now(); this.delayed.push(t.runAfter, t); }
  }
}

const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
const tick = () => new Promise<void>((r) => setImmediate(r));

export type LoadOptions = { contexts: number; buyersPerContext?: number; concurrency: number; workers?: number; latencyMs?: number; cost?: number; credits?: number | null;
  failRate?: number; rateLimitRate?: number; crashRate?: number; seed?: number; /** Cadence et budget d'un passage planifié ; absents = workers continus. */ passEveryMs?: number; budgetMs?: number; maxTasks?: number };

export async function runLoad(o: LoadOptions) {
  const clock = new Clock(); const rand = rng(o.seed ?? 1); const cost = o.cost ?? 2; const latency = o.latencyMs ?? 6400; const wall = Date.now();
  const q = new IndexedQueue({ concurrency: o.concurrency, credits: o.credits === undefined ? Number.MAX_SAFE_INTEGER : o.credits }, () => clock.t);
  for (let i = 0; i < o.contexts; i++) for (let b = 0; b < (o.buyersPerContext ?? 1); b++) q.plan(`c${i}`, cost);
  const success = new Uint8Array(o.contexts); let inFlight = 0, maxInFlight = 0, calls = 0, crashes = 0, passes = 0, credits = 0;
  const port: QueuePort = { claim: (w, p, l) => q.claim(w, p, l),
    // Worker interrompu après l'appel, avant d'avoir enregistré sa réponse.
    complete: async (t, r) => { if (rand() < (o.crashRate ?? 0)) { crashes++; return; } await q.complete(t, r); } };
  const exec = async (task: CollectionTask) => {
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); calls++;
    const ms = latency * (0.5 + rand()); await clock.sleep(ms); inFlight--;
    const x = rand();
    if (x < (o.failRate ?? 0)) throw new Error("HTTP 500");
    if (x < (o.failRate ?? 0) + (o.rateLimitRate ?? 0)) throw new Error("HTTP 429");
    success[Number(task.id)]!++;
    return { outcome: "price_unchanged", credits: cost, ms };
  };
  const every = o.passEveryMs ?? 60_000;
  for (;;) {
    passes++; const before = calls; let active = o.workers ?? o.concurrency;
    for (let w = 0; w < (o.workers ?? o.concurrency); w++)
      void processTasks(port, `p${passes}w${w}`, ["sim"], exec, { now: () => clock.t, budgetMs: o.budgetMs ?? Infinity, maxTasks: o.maxTasks ?? Infinity }).then((s) => { credits += s.credits; active--; });
    while (active > 0) { clock.next(); await tick(); }
    const wake = q.nextWake();
    if (q.readyCount > 0 && calls > before) clock.t = Math.max(clock.t, (Math.floor((clock.t - 1) / every) + 1) * every); // prochain passage planifié
    else if (wake != null) clock.t = Math.max((Math.floor(clock.t / every) + 1) * every, wake + 1);
    else break; // plus rien à faire, ou file bloquée faute de crédits
  }
  const by = { done: 0, failed: 0, uncertain: 0, blocked_budget: 0, other: 0 }; let duplicateExecutions = 0;
  credits = 0; // crédits réellement enregistrés par la file (un worker interrompu n'enregistre rien : son appel est compté à part, supposé facturé)
  for (const t of q.byKey.values()) { credits += t.creditsSpent ?? 0; if (t.status in by) by[t.status as keyof typeof by]++; else by.other++; }
  if (by.blocked_budget) by.blocked_budget += by.other, by.other = 0; // les suivantes attendent derrière la première bloquée, visibles comme non financées
  for (const n of success) if (n > 1) duplicateExecutions++;
  return { contexts: o.contexts, purchases: o.contexts * (o.buyersPerContext ?? 1), created: q.byKey.size, duplicatesRejected: q.stats.duplicatesRejected, ...by, lost: by.other, duplicateExecutions,
    conflicts: Math.max(0, maxInFlight - o.concurrency), maxInFlight, calls, retries: calls - by.done - by.uncertain - by.failed, crashes, creditsSpent: credits, creditsAssumedBilled: q.stats.assumedBilled,
    passes, virtualHours: clock.t / 3_600_000, perHour: clock.t > 0 ? Math.round((by.done / clock.t) * 3_600_000) : 0, wallMs: Date.now() - wall };
}
