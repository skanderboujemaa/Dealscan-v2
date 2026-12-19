// Relevé de prix du pilote : même garde financière que le lot livré (préparation, envoi unique, règlement, publication),
// pour les deux portées. « local » = magasin confirmé (qualification livrée, inchangée) ; « online » = prix du site, magasin non confirmé.
import { isCollectionBinding, qualifyCollection, type CollectionGate } from "@/lib/ident/bluecart-collection.server.mjs";
import { explicitRequestCredits } from "./x1-economic.mjs";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import { matchReadingOutcome, qualifyOnlinePrice } from "@/lib/online-price";

const ACCOUNT = "https://api.bluecartapi.com/account?api_key=";
const MARKET = { domain: "walmart.ca", sellers: ["walmart", "walmart canada", "walmart.ca"], currency: "CAD", provider: "bluecart_walmart_ca", country: "CA", currencySymbols: ["$", "CA$", "C$", "CAD"] };
type Reading = { taskId: string; attempt: number; confirmed: boolean; reasons: string[] };
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
type Binding = { status?: unknown; scope?: unknown; taskId?: unknown; contextId?: unknown; attempt?: unknown; itemId?: unknown; gtin?: unknown; title?: unknown; variantKey?: unknown; store?: unknown; zoneKey?: unknown; worker?: unknown };
type Account = { used: number | null; remaining: number | null };

export async function runPriceCollection(o: { apiKey: string; worker: string; gate: CollectionGate & { reading?: (x: Reading) => Promise<unknown> }; transport: typeof fetch; now?: () => Date }) {
  const now = o.now ?? (() => new Date());
  const account = async (): Promise<Account> => {
    try {
      // « manual » : le serveur publié refuse redirect "error" ; une redirection reste refusée (réponse non 2xx).
      const r = await o.transport(ACCOUNT + encodeURIComponent(o.apiKey), { signal: AbortSignal.timeout(8000), redirect: "manual" });
      if (!r.ok) { console.error("[bluecart] solde indisponible", { motif: "http", status: r.status }); return { used: null, remaining: null }; }
      const a = ((await r.json()) as { account_info?: { credits_used?: unknown; credits_remaining?: unknown } }).account_info;
      const int = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
      const read = { used: int(a?.credits_used), remaining: int(a?.credits_remaining) };
      if (read.remaining === null) console.error("[bluecart] solde indisponible", { motif: "reponse_illisible" });
      else console.info("[bluecart] solde lu", read);
      return read;
    } catch (e) {
      // Jamais la clé : le message est expurgé de la clé et de sa forme encodée.
      const text = e instanceof Error ? `${e.name}: ${e.message}` : "erreur inconnue";
      console.error("[bluecart] solde indisponible", { motif: "exception", detail: text.split(o.apiKey).join("***").split(encodeURIComponent(o.apiKey)).join("***").slice(0, 300) });
      return { used: null, remaining: null };
    }
  };
  const started = now().toISOString();
  const before = await account();
  if (before.remaining === null || before.remaining < 1) return { status: "balance_unavailable" };
  let t: Binding;
  try { t = ((await o.gate.prepare({ worker: o.worker, started, remaining: before.remaining })) ?? {}) as Binding; } catch { return { status: "prepare_uncertain" }; }
  if (t.status !== "dispatched") return { status: typeof t.status === "string" ? t.status : "prepare_refused" };
  const online = t.scope === "online";
  const bound = online
    ? uuid(t.taskId) && uuid(t.contextId) && t.attempt === 1 && typeof t.itemId === "string" && /^\d{1,30}$/.test(t.itemId) && typeof t.gtin === "string" && typeof t.title === "string" && !!t.title.trim() && typeof t.variantKey === "string" && !!t.variantKey.trim() && t.store == null && t.zoneKey === "online"
    : isCollectionBinding(t);
  if (!bound || t.worker !== o.worker) return { status: "binding_uncertain" };
  const taskId = t.taskId as string, attempt = t.attempt as number, itemId = t.itemId as string;
  let body: unknown;
  try {
    // Portée en ligne : aucun magasin n'est demandé, donc aucun magasin n'est revendiqué.
    const params = new URLSearchParams({ api_key: o.apiKey, walmart_domain: MARKET.domain, type: "product", item_id: itemId, ...(online ? {} : { store_id: String(t.store).replace(/^0+(?=\d)/, "") }) });
    const r = await o.transport("https://api.bluecartapi.com/request?" + params, { signal: AbortSignal.timeout(25000), redirect: "manual" });
    if (!r.ok) throw new Error("provider_http");
    body = await r.json();
  } catch {
    try { await o.gate.settle({ taskId, worker: o.worker, attempt, credits: null, known: false }); } catch { /* règlement incertain : rapprochement ultérieur */ }
    return { status: "billing_uncertain" };
  }
  const info = (body as { request_info?: { success?: unknown; credits_used_this_request?: unknown } } | null)?.request_info;
  // Le compteur global ne constitue pas une preuve de facturation individuelle.
  const credits = explicitRequestCredits(info);
  const known = credits !== null;
  let settled = false;
  try { settled = (await o.gate.settle({ taskId, worker: o.worker, attempt, credits, known })) === true; } catch { /* voir ci-dessous */ }
  if (!known || !settled) return { status: "billing_uncertain" };
  if (credits !== null && credits > 1) return { status: "quota_overrun", credits };
  const fetchedAt = now().toISOString();
  const q = online
    ? qualifyOnlinePrice({ taskId, attempt, itemId, gtin: t.gtin as string, title: t.title as string, variantKey: t.variantKey as string }, body, fetchedAt, MARKET)
    : { ...qualifyCollection(t, body, fetchedAt), observed: null };
  // Identité exacte relue sur la fiche (article, code-barres, variante) : seule base d'un renouvellement de la correspondance marchande.
  // Le même relevé renouvelle la correspondance (avant la publication, qui l'exige fraîche) ou l'envoie en requalification ; jamais de requête de plus.
  const outcome = matchReadingOutcome(q.reasons);
  const identity = outcome.action === "renew" ? { provider: MARKET.provider, gtin: t.gtin as string } : null;
  let match: string | null = null;
  if (o.gate.reading && outcome.action !== "none") {
    try { match = String(await o.gate.reading({ taskId, attempt, confirmed: outcome.action === "renew", reasons: outcome.reasons })); } catch { match = "uncertain"; }
  }
  if (!q.proof) return { status: "price_rejected", task: taskId, scope: online ? "online" : "local", credits, reasons: q.reasons, observed: q.observed, identity, match };
  try {
    const result = (await o.gate.publish({ taskId, attempt, contextId: t.contextId as string, proof: q.proof })) as { status?: unknown } | null;
    return { status: typeof result?.status === "string" ? result.status : "publication_refused", task: taskId, scope: online ? "online" : "local", credits, identity, match };
  } catch { return { status: "publication_uncertain", credits, identity, match }; }
}

export const SCHEDULE_KEY = "launch_collection";
/** Suite d'un relevé : la correspondance marchande est renouvelée ou requalifiée en base par le relevé lui-même (ds_match_reading) ; le résultat est
 * journalisé (sans prix ni clé) avec les trente derniers, pour que chaque passage reste traçable. */
export async function recordCollectionRun(admin: SupabaseClient<Database>, result: { status: string; identity?: { provider: string; gtin: string } | null } & Record<string, unknown>, now = new Date()) {
  const { data: row } = await admin.from("engine_controls").select("details").eq("engine_key", SCHEDULE_KEY).maybeSingle();
  if (!row) return;
  const details = (row.details ?? {}) as { journal?: unknown };
  const { identity, ...last } = result;
  const entry = { ...last, identityConfirmed: !!identity, at: now.toISOString() };
  const paid = typeof result["credits"] === "number";
  const journal = paid ? [...(Array.isArray(details.journal) ? details.journal : []), entry].slice(-30) : details.journal;
  await admin.from("engine_controls").update({ details: { ...details, [paid ? "last" : "last_skipped"]: entry, ...(journal ? { journal } : {}) } as NonNullable<Json>, updated_at: now.toISOString() }).eq("engine_key", SCHEDULE_KEY);
}
