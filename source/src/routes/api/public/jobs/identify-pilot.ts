import { identBindingSchema } from "@/lib/ident/ident-binding";
import { legacyFrozenResponse } from "@/lib/legacy-freeze";
import { nextTerm } from "@/lib/ident/decision-core";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import { attemptCandidates, candidateRejections, nextIdentStep, providerGtin, type IdentCandidateRow } from "@/lib/ident/ident-pilot";

const PROVIDER = "bluecart";
import { runBoundIdentification, type IdentRequest } from "@/lib/ident/bridge.server.mjs";

const bodySchema = z.object({ item: z.string().uuid().optional(), auto: z.literal(true).optional(), token: z.string().uuid().optional(), task: z.literal("ident_auto").optional(), reconcile: z.object({ usedBefore: z.number().int().min(0), source: z.string().min(1).max(300) }).strict().optional() }).strict();

/** Compteur de requêtes du compte fournisseur (consultation gratuite), lu avec les mêmes options de transport que l'adaptateur. */
async function providerUsed(apiKey: string): Promise<number | null> {
  try {
    const r = await fetch(`https://api.bluecartapi.com/account?api_key=${encodeURIComponent(apiKey)}`, { signal: AbortSignal.timeout(25000), redirect: "manual" });
    if (!r.ok) return null;
    const used = ((await r.json()) as { account_info?: { credits_used?: unknown } }).account_info?.credits_used;
    return typeof used === "number" && Number.isSafeInteger(used) && used >= 0 ? used : null;
  } catch (e) {
    console.error("identify-pilot account", e instanceof Error ? e.name : "unknown");
    return null;
  }
}
type Rpc = { rpc(name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: unknown }> };

/** Identification pilote par BlueCart : un appel par requête, toujours réservé et réglé par le moteur financier (ds_ident_*).
 * Fermée hors de la copie isolée et sans l'interrupteur DEALSCAN_DEV_IDENT_BLUECART ; aucun prix n'est publié ici. */
export const Route = createFileRoute("/api/public/jobs/identify-pilot")({
  server: {
    handlers: {
      POST: async ({ request }) => {
    const frozen = legacyFrozenResponse(); if (frozen) return frozen; // V1 : ancien moteur gelé
        if (process.env["DEALSCAN_MONITORING_PREVIEW"] !== "1" || process.env["DEALSCAN_DEV_IDENT_BLUECART"] !== "1")
          return new Response("Identification pilot disabled", { status: 503 });
        const body = bodySchema.safeParse(await request.clone().json().catch(() => null));
        if (!body.success) return new Response("Invalid request", { status: 400 });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        // Relais automatique : la base rappelle cette route avec un jeton à usage unique (wake_ident), valable 10 minutes.
        if (body.data.task === "ident_auto" && body.data.token) {
          const { data: used } = await supabaseAdmin.from("job_wakeups").delete().eq("token", body.data.token).gte("created_at", new Date(Date.now() - 600_000).toISOString()).select("token");
          if (!used?.length) return new Response("Unauthorized", { status: 401 });
        } else {
          const authFailure = await authenticateCronRequest(request);
          if (authFailure) return authFailure;
        }
        const auto = body.data.task === "ident_auto" || body.data.auto === true;
        if (!auto && !body.data.item) return new Response("Invalid request", { status: 400 });
        const admin = supabaseAdmin as unknown as Rpc;
        const rpc = async (name: string, args: Record<string, unknown>) => {
          const { data, error } = await admin.rpc(name, args);
          if (error) throw new Error(`ident rpc ${name} failed`);
          return data;
        };
        const step = async (item: string, reconcile?: { usedBefore: number; source: string }): Promise<Response> => {
          const binding = identBindingSchema.safeParse(await rpc("ds_ident_pilot_binding", { p_item: item }));
          if (!binding.success) return Response.json({ status: "no_active_grant" });
          const apiKey = process.env["BLUECART_API_KEY"];
          if (!apiKey) return new Response("Identification unavailable", { status: 503 });
          // Never release a reservation based on a caller-provided account counter.
          if (reconcile) return Response.json({ status: "manual_billing_review_required" }, { status: 409 });
          if (binding.data.attempts.some(a=>a.state==="reserved" || a.state==="uncertain")) return Response.json({status:"billing_hold"});
          // Indices tirés du ticket, du catalogue interne et des bases gratuites : ils servent à chercher et à filtrer, jamais à confirmer.
          const { identHints, readRefusals, recordRefusals } = await import("@/lib/ident/ident-terms.server");
          const { selectNamed } = await import("@/lib/search-provider");
          const hints = await identHints(supabaseAdmin, item, fetch, binding.data.expectedGtin);
          const refs = hints?.refs ?? [];
          const gtin13 = binding.data.expectedGtin.slice(1);
          // Mémoire partagée des refus : une fiche déjà refusée n'est jamais relue, un terme déjà vide n'est jamais renvoyé.
          const memory = await readRefusals(supabaseAdmin, PROVIDER, gtin13);
          const gate = (c: IdentCandidateRow) => candidateRejections(refs, c.title);
          const pick = (candidates: IdentCandidateRow[]) =>
            hints ? selectNamed(hints.label, hints.names, candidates.map((c) => ({ itemId: c.itemId, productId: null, title: c.title ?? "", price: null })), {})?.itemId ?? null : null;
          let current = binding.data;
          let step = nextIdentStep(current, { gate, pick, rejected: Object.keys(memory.items) });
          for (let i = 0; i < 4 && step.operation === "exhaust"; i++) {
            // Clôture sans appel : fiche refusée, ou recherche sans candidat compatible. Tout reste dans l'historique et compté dans les plafonds.
            const closing = current.attempts.find((a) => a.id === (step as { attemptId: string }).attemptId);
            if (step.of === "search" && closing && (closing.result as {status?:unknown} | null)?.status === "candidates") {
              const filtered = Object.fromEntries(attemptCandidates(closing.result).filter((c) => !c.exactGtin).map((c) => [c.itemId, gate(c)] as const).filter(([, r]) => r.length));
              const sent = (closing.result as { term?: unknown } | null)?.term;
              Object.assign(memory.items, filtered);
              await recordRefusals(supabaseAdmin, PROVIDER, gtin13, { items: filtered, emptyTerm: typeof sent === "string" ? sent : null });
            }
            if ((await rpc("ds_ident_exhaust", { p_attempt: step.attemptId })) !== true) return Response.json({ status: "stopped", reason: "exhaust_refused" });
            const again = identBindingSchema.safeParse(await rpc("ds_ident_pilot_binding", { p_item: item }));
            if (!again.success) return Response.json({ status: "no_active_grant" });
            if (again.data.grantId !== binding.data.grantId || again.data.expectedGtin !== binding.data.expectedGtin
              || again.data.storeId !== binding.data.storeId || again.data.userId !== binding.data.userId) return Response.json({ status: "binding_changed" });
            current = again.data;
            step = nextIdentStep(current, { gate, pick, rejected: Object.keys(memory.items) });
          }
          if (step.operation === "exhaust") return Response.json({ status: "stopped", reason: "exhaust_pending" });
          if (step.operation === null) return Response.json({ status: "stopped", reason: step.reason });
          let term: string | null = null;
          if (step.operation === "search" && (step.named || hints?.terms.length)) {
            const tried = new Set([...memory.emptyTerms, ...current.attempts.filter((a) => a.state !== "released").map((a) => (a.result as { term?: unknown } | null)?.term).filter((t): t is string => typeof t === "string")].map((t) => t.toLowerCase()));
            term = nextTerm(hints?.terms ?? [], [...tried]);
            if (!term && step.named) return Response.json({ status: "stopped", reason: "search_terms_exhausted" });
          }
          const base = { grantId: binding.data.grantId, userId: binding.data.userId, expectedGtin: providerGtin(binding.data.expectedGtin) };
          const req: IdentRequest = step.operation === "search"
            ? { ...base, operation: "search", ...(term ? { searchTerm: term } : {}) }
            : { ...base, operation: "detail", itemId: step.itemId, storeId: binding.data.storeId };
          const operation = step.operation;
          // La preuve enregistrée garde le terme envoyé et sa source.
          const boundRpc = async (name: string, args: Record<string, unknown>) =>
            rpc(name, name === "ds_ident_save_result" && term ? { ...args, p_result: { ...(args["p_result"] as Record<string, unknown>), term, termSource: hints?.termSource ?? null } } : args);
          // Keep the original provider response. Never synthesize a charge from the account counter.
          const transport: typeof fetch = async (input, init) => {
            const response = await fetch(input, init);
            console.info("identify-pilot provider", { operation, named: !!term, http: response.status });
            return response;
          };
          if (await providerUsed(apiKey) === null) return Response.json({ status: "balance_unavailable" });
          const result = await runBoundIdentification({ rpc: boundRpc, binding: req, apiKey, transport, enabled: true });
          // Identité confirmée par la fiche (même code-barres, même article) : enregistrement au catalogue et reprise du ticket, sans nouvelle lecture.
          if (operation === "detail" && result.status === "unconfirmed" && result.proofSaved === true && result.rejection && step.operation === "detail") await recordRefusals(supabaseAdmin, PROVIDER, gtin13, { items: { [step.itemId]: result.rejection.reasons } });
          let catalog: { status: string } | null = null;
          if (result.status === "identity_candidate" && result.identity) {
            if (binding.data.purpose === "merchant_match") {
              // Produit déjà identifié : seule sa référence marchande est enregistrée, l'identité du catalogue n'est pas touchée.
              const { recordMerchantMatch } = await import("@/lib/merchant-matching.server");
              const done = await recordMerchantMatch(supabaseAdmin, item, result.identity, "bluecart_walmart_ca", `https://www.walmart.ca/fr/ip/${result.identity.itemId}`, result.storeMatches === true ? binding.data.storeId : null);
              catalog = { status: done.status };
            } else {
              const { registerProviderIdentity } = await import("@/lib/ident/ident-catalog.server");
              const done = await registerProviderIdentity(supabaseAdmin, item, result.identity, "bluecart_walmart_ca");
              catalog = { status: done.status };
              if (done.status === "registered") {
                // La même fiche confirme aussi la référence marchande : enregistrée sans autre appel, la surveillance peut être rattachée.
                const { recordMerchantMatch } = await import("@/lib/merchant-matching.server");
                const matched = await recordMerchantMatch(supabaseAdmin, item, result.identity, "bluecart_walmart_ca", `https://www.walmart.ca/fr/ip/${result.identity.itemId}`, result.storeMatches === true ? binding.data.storeId : null).catch(() => null);
                if (matched) catalog = { status: `${done.status}+${matched.status}` };
              }
            }
          }
          return Response.json({
            status: result.status === "identity_candidate" && !["matched","registered+matched"].includes(catalog?.status ?? "")
              ? "catalog_pending" : result.status, operation, ...(term ? { named: true, termSource: hints?.termSource ?? null } : {}),
            ...(result.candidates ? { candidates: result.candidates.length } : {}),
            ...(result.identity ? { identity: result.identity, storeMatches: result.storeMatches === true, pricePublishable: false } : {}),
            ...(result.rejection ? { reasons: result.rejection.reasons, proofSaved: result.proofSaved === true } : {}),
            ...(catalog ? { catalog } : {}),
          });
        };
        try {
          if (auto) {
            const { runAutoIdentification } = await import("@/lib/ident/ident-auto.server");
            return Response.json({ status: "auto", ...(await runAutoIdentification(supabaseAdmin, rpc, (item) => step(item))) });
          }
          return await step(body.data.item as string, body.data.reconcile);
        } catch (e) {
          console.error("identify-pilot failed", e instanceof Error ? e.name : "unknown");
          return new Response("Identification unavailable", { status: 503 });
        }
      },
    },
  },
});
