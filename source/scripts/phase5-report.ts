/** Rapport de la phase 5 : tests de charge logiciels et simulations économiques. Aucun appel fournisseur, aucune écriture en base. */
import { expectedMutualization, simulate, type Connector, type PlanTier, type Scenario } from "../src/lib/economic-simulation";
import { runLoad } from "../src/test/support/price-load-sim";

const FX = 1.4371;
const SCAVIO: PlanTier[] = [{ name: "Hobby", price: 15, credits: 3000, concurrency: 1 }, { name: "Project", price: 30, credits: 10000, concurrency: 5 }, { name: "Bootstrap", price: 100, credits: 50000, concurrency: 10 },
  { name: "Startup", price: 250, credits: 150000, concurrency: 15 }, { name: "Growth", price: 500, credits: 500000, concurrency: 50 }];
const BLUECART: PlanTier[] = [{ name: "Hobbyist", price: 18, credits: 500 }, { name: "Starter", price: 66, credits: 10000 }, { name: "Production", price: 375, credits: 250000 }, { name: "BigData", price: 1000, credits: 1_000_000 },
  { name: "ScaleUp", price: 2200, credits: 2_500_000 }, { name: "Platform", price: 4000, credits: 5_000_000 }, { name: "Volume", price: 9000, credits: 20_000_000 }];
const IDENT = Number(process.env["IDENT_CREDITS"] ?? 5.6);
const f = (n: number | null, d = 2) => (n == null ? "inconnu" : n.toLocaleString("fr-CA", { minimumFractionDigits: d, maximumFractionDigits: d }));
const i = (n: number) => n.toLocaleString("fr-CA");
const walmart = (plans = SCAVIO, readCredits = 2, share = 1, freeShare = 0): Connector => ({ merchant: "walmart.ca", share, readCredits, identCredits: IDENT, plans, freeShare });
const base: Scenario = { users: 1, tickets: 8, products: 10, watchDays: 30, reuseRate: 0, mutualization: 0, fx: FX, connectors: [walmart()], billing: "purchased", aiReadCad: null, infraCad: null, notificationCad: null };
const VERDICT = { exceeds: "dépasse", not_demonstrated: "non démontré", within: "respecté" };
const out: string[] = [];
const table = (head: string[], rows: string[][]) => { out.push(`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`), ""); };

out.push("## Tarifs marginaux (CAD par relevé, forfait utilisé à 100 %)", "");
table(["Fournisseur", "Forfait", "USD/mois", "Crédits", "CAD par crédit", "Relevés par crédit", "CAD pour 2 400 relevés"],
  [...SCAVIO.map((p) => ["Scavio", p.name, i(p.price), i(p.credits), f((p.price / p.credits) * FX, 5), "0,5", f((p.price / p.credits) * FX * 4800)]),
   ...BLUECART.map((p) => ["BlueCart", p.name, i(p.price), i(p.credits), f((p.price / p.credits) * FX, 5), "1", f((p.price / p.credits) * FX * 2400)])]);

const scenarios: [string, Partial<Scenario>, number][] = [
  ["Défavorable (aucune mutualisation, aucune réutilisation)", { mutualization: 0, reuseRate: 0 }, 0],
  ["Lancement (mutualisation 10 %, réutilisation 30 %)", { mutualization: 0.1, reuseRate: 0.3 }, 0],
  ["Intermédiaire (mutualisation 50 %, réutilisation 70 %, 20 % gratuit)", { mutualization: 0.5, reuseRate: 0.7 }, 0.2],
  ["Cible (mutualisation 90 %, réutilisation 95 %, 50 % gratuit)", { mutualization: 0.9, reuseRate: 0.95 }, 0.5],
  ["Seuil (mutualisation 97 %, réutilisation 98 %, 50 % gratuit)", { mutualization: 0.97, reuseRate: 0.98 }, 0.5]];
const VOLUMES = [1, 100, 1000, 5000, 20_000, 150_000, 500_000, 2_000_000];
for (const [name, over, free] of scenarios) {
  out.push(`## ${name} — connecteur Scavio/Walmart seul, forfaits entiers achetés`, "");
  table(["Utilisateurs", "Surveillance", "Identification", "Forfait inutilisé", "Total connu", "Forfait retenu", "Utilisation", "Relevés/jour", "Simultanés 24 h / 4 h", "Plafond 1 CAD"],
    VOLUMES.map((users) => { const r = simulate({ ...base, ...over, users, connectors: [walmart(SCAVIO, 2, 1, free)] }); const p = r.purchases[0]!;
      return [i(users), f(r.watch), f(r.identification), f(r.unusedPlan), f(r.knownTotal), `${p.count} × ${p.plan}`, `${f((p.utilization ?? 0) * 100, 0)} %`, i(r.readingsPerDay), `${i(r.concurrency24h)} / ${i(r.concurrency4h)}`, VERDICT[r.verdict]]; }));
}
out.push("## Sensibilités (20 000 utilisateurs, scénario de lancement sauf mention)", "");
const launch: Scenario = { ...base, users: 20_000, mutualization: 0.1, reuseRate: 0.3 };
const line = (label: string, s: Scenario) => { const r = simulate(s); return [label, f(r.watch), f(r.identification), f(r.unusedPlan), f(r.knownTotal), `${f(r.coveredShare * 100, 0)} %`, VERDICT[r.verdict]]; };
table(["Variation", "Surveillance", "Identification", "Forfait inutilisé", "Total connu", "Achats couverts", "Plafond 1 CAD"], [
  line("Référence lancement", launch),
  line("Durée de surveillance 14 jours", { ...launch, watchDays: 14 }), line("Durée de surveillance 90 jours", { ...launch, watchDays: 90 }),
  line("Forfait utilisé à 50 % (tarif marginal Growth)", { ...launch, billing: "marginal", referencePlan: "Growth", utilization: 0.5 }),
  line("Forfait utilisé à 100 % (tarif marginal Growth)", { ...launch, billing: "marginal", referencePlan: "Growth" }),
  line("BlueCart (1 requête par relevé, prix non localisé)", { ...launch, connectors: [walmart(BLUECART, 1)] }),
  line("Walmart 25 % des achats, autres enseignes non mesurées", { ...launch, connectors: [walmart(SCAVIO, 2, 0.25), { merchant: "autres", share: 0.75, readCredits: null, identCredits: null, plans: null }] }),
  line("Walmart 10 % des achats, autres enseignes non mesurées", { ...launch, connectors: [walmart(SCAVIO, 2, 0.1), { merchant: "autres", share: 0.9, readCredits: null, identCredits: null, plans: null }] }),
  line("Sources officielles gratuites 50 %", { ...launch, connectors: [walmart(SCAVIO, 2, 1, 0.5)] }),
  line("Réutilisation des identifications 90 %", { ...launch, reuseRate: 0.9 }),
]);
out.push("## Mutualisation attendue selon prix national ou local (hypothèse : 120 000 produits par enseigne, 400 magasins, demande uniforme)", "");
table(["Utilisateurs", "Achats surveillés", "Prix national", "Prix local"], VOLUMES.map((u) => [i(u), i(u * 80), `${f(expectedMutualization(u * 80, 120_000) * 100, 1)} %`, `${f(expectedMutualization(u * 80, 120_000 * 400) * 100, 1)} %`]));

const full = process.env["LOAD_FULL"] === "1";
const runs: [number, number, Partial<Parameters<typeof runLoad>[0]>, string][] = [
  [1000, 1, { workers: 1, budgetMs: 75_000, maxTasks: 50 }, "production actuelle (1 worker, passage 75 s/min)"],
  [1000, 1, {}, "worker continu"], [1000, 5, {}, "workers continus"],
  [10_000, 5, {}, "workers continus"], [10_000, 15, {}, "workers continus"], [10_000, 50, {}, "workers continus"],
  [100_000, 15, {}, "workers continus"], [100_000, 50, {}, "workers continus"],
  ...(full ? ([[1_000_000, 50, {}, "workers continus"], [1_000_000, 500, {}, "workers continus (hors forfaits publiés)"]] as [number, number, object, string][]) : [])];
out.push("## Tests de charge logiciels (réponses simulées de 6,4 s ± 50 %, 2 % d'échecs, 0,5 % de limites de débit, 0,2 % d'interruptions, 3 acheteurs par contexte)", "");
const rows: string[][] = [];
for (const [contexts, concurrency, extra, mode] of runs) {
  const r = await runLoad({ contexts, buyersPerContext: 3, concurrency, failRate: 0.02, rateLimitRate: 0.005, crashRate: 0.002, ...extra });
  rows.push([i(contexts), String(concurrency), mode, f(r.virtualHours, 1), i(r.perHour), i(r.done), i(r.failed), i(r.uncertain), i(r.retries), String(r.duplicateExecutions), String(r.lost), String(r.conflicts), i(r.creditsSpent + r.creditsAssumedBilled), f((r.creditsSpent + r.creditsAssumedBilled) * (500 / 500000) * FX), `${f(r.wallMs / 1000, 1)} s`]);
}
table(["Contextes", "Concurrence", "Mode", "Durée simulée (h)", "Relevés/h", "Faits", "Échecs", "Incertains", "Reprises", "Doublons", "Perdues", "Conflits", "Crédits", "CAD (Growth)", "Calcul"], rows);
console.log(out.join("\n"));
