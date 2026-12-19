import { CostControlCenter } from "@/components/dealscan/cost-control-center";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { AppShell, EmptyState } from "@/components/dealscan/app-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { getCostDashboard } from "@/lib/cost.functions";

export const Route = createFileRoute("/admin/couts")({
  head: () => ({ meta: [{ title: "Coûts — Administration DealScan" }, { name: "robots", content: "noindex" }] }),
  component: () => (
    <AppShell title="Coûts d'exploitation">
      <CostDashboard />
    </AppShell>
  ),
});

const cad = (v: number | null | undefined, digits = 4) => (v == null ? "Inconnu" : new Intl.NumberFormat("fr-CA", { style: "currency", currency: "CAD", minimumFractionDigits: 2, maximumFractionDigits: digits }).format(v));
const qty = (v: number | null | undefined) => (v == null ? "Inconnu" : new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 2 }).format(v));
const ALERTS = { ok: ["Sous le seuil de vigilance", "text-success"], watch: ["Vigilance", "text-warning"], risk: ["Risque de dépassement", "text-warning"], ceiling: ["Coût au niveau du plafond ou au-delà", "text-destructive"], unknown: ["Non mesurable", "text-muted-foreground"] } as const;

function Card({ title, children }: { title: string; children: ReactNode }) {
  return <section className="rounded-3xl border border-border bg-card p-4"><h2 className="mb-3 text-base font-bold">{title}</h2>{children}</section>;
}
function Rows({ rows }: { rows: [string, string][] }) {
  return <dl className="space-y-2 text-sm">{rows.map(([k, v]) => <div key={k} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3"><dt className="min-w-0 text-muted-foreground">{k}</dt><dd className="text-right font-medium">{v}</dd></div>)}</dl>;
}

function CostDashboard() {
  const fetchDashboard = useServerFn(getCostDashboard);
  const { data, isPending, error, refetch, isFetching } = useQuery({ queryKey: ["admin", "costs"], queryFn: () => fetchDashboard() });
  if (isPending) return <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-32 rounded-3xl" />)}</div>;
  if (error) return <p className="text-sm text-destructive">Impossible de charger les coûts. Réessayez dans un instant.</p>;
  if (!data.allowed) return <EmptyState icon={ShieldAlert} title="Accès réservé" text="Cette page est réservée aux administrateurs de DealScan." />;
  const d = data.dashboard; const s = d.summary; const [alertLabel, alertTone] = ALERTS[s.alert];
  const buckets = (list: typeof s.byProvider): [string, string][] => list.map((b) => [b.key, `${qty(b.credits)} crédits · ${b.unknown > 0 && b.commercialCad === 0 ? "coût inconnu" : cad(b.commercialCad)} · payé ${cad(b.paidCad, 2)}`]);
  return (
    <div className="space-y-4">
      <CostControlCenter rows={d.costRows} generatedAt={d.generatedAt} onRefresh={() => { void refetch(); }} refreshing={isFetching} />
      <Card title="Plafond de réservations OCR — aujourd’hui (UTC)">
        {d.ocrBudget ? <><Rows rows={[
          ["Limite quotidienne", d.ocrBudget.dailyLimit === null ? "Non configurée" : qty(d.ocrBudget.dailyLimit)],
          ["Réservations consommées", qty(d.ocrBudget.used)], ["Remise à zéro", d.ocrBudget.resetAt],
          ["Alerte", ({ disabled: "Inactif", blocked: "Plafond atteint — nouvelles réservations bloquées", risk: "90 % ou plus", watch: "75 % ou plus", ok: "Sous 75 %" })[d.ocrBudget.alert]],
        ]} />{d.ocrBudget.dailyLimit !== null && <progress className="mt-3 w-full" max={Math.max(1, d.ocrBudget.dailyLimit)} value={d.ocrBudget.dailyLimit === 0 ? 1 : Math.min(d.ocrBudget.used, d.ocrBudget.dailyLimit)} />}</> : <p className="text-sm text-muted-foreground">État du plafond inconnu : migration ou lecture à vérifier.</p>}
        <p className="mt-2 text-xs text-muted-foreground">Limite du nombre de réservations, pas des dollars facturés. Les tentatives incertaines restent comptées. Configuration SQL réservée à l'exploitant ; aucune notification externe automatique.</p>
      </Card>
      <Card title={`Registre permanent OCR — ${s.month} (UTC)`}>
        <p className="mb-3 text-xs text-muted-foreground">Depuis la migration RE06 uniquement. Réservations, pas preuve de facturation. Ne pas additionner aux journaux historiques ci-dessous.</p>
        {d.persistentOcr ? <Rows rows={[
          ["Réservations", qty(d.persistentOcr.reserved)], ["Résultats enregistrés", qty(d.persistentOcr.completed)],
          ["Réservations non résolues", qty(d.persistentOcr.unresolved)], ["Facturation inconnue", qty(d.persistentOcr.unknownBilling)],
          ["Montant confirmé", cad(d.persistentOcr.confirmedCad)], ["Montant estimé", cad(d.persistentOcr.estimatedCad)],
          ["Tokens entrants connus", qty(d.persistentOcr.inputTokens)], ["Tokens sortants connus", qty(d.persistentOcr.outputTokens)],
          ["Consommation incomplète", qty(d.persistentOcr.missingUsage)],
        ]} /> : <p className="text-sm text-muted-foreground">Registre indisponible : migration ou lecture à vérifier.</p>}
      </Card>
      <Card title="Télémétrie IA — lectures enregistrées"><Rows rows={d.ocrTelemetry.filter(t => t.model !== null).map((t,i): [string,string] => [`${t.day} · ${t.model} · ${i+1}`, `${qty(t.calls)} appel(s) · ${t.usage && typeof t.usage === "object" ? JSON.stringify(t.usage) : "tokens inconnus"} · montant facturé inconnu`])} /></Card>
      <Card title={`Coût par utilisateur — ${s.month}`}>
        <p className="text-3xl font-extrabold">{cad(s.perUserMonth)}{s.partial ? <span className="text-base font-semibold text-muted-foreground"> minimum</span> : null}</p>
        <p className={`mt-1 text-sm font-semibold ${alertTone}`}>{alertLabel}</p>
        <p className="mt-2 text-sm text-muted-foreground">Seuils : {cad(d.thresholds.watch, 2)} vigilance · {cad(d.thresholds.risk, 2)} risque · {cad(d.thresholds.ceiling, 2)} plafond. Abonnement {cad(d.assumptions.subscription_cad, 2)}. Plafond de {cad(d.thresholds.ceiling, 2)} par utilisateur et par mois : Non démontré tant que les coûts complets, les droits commerciaux et les performances réelles ne sont pas validés.{s.partial ? " Certaines opérations ont un coût inconnu : ce montant est un minimum." : ""}</p>
      </Card>
      <Card title="Coûts réels du mois">
        <Rows rows={[
          ["Crédits fournisseurs consommés", qty(s.credits)], ["Réellement payé", cad(s.paidCad, 2)], ["Au tarif commercial de référence", cad(s.commercialCad)],
          ["Coût par ticket", cad(s.perTicket)], ["Coût par produit identifié", cad(s.perIdentifiedProduct)], ["Coût par observation de prix", cad(s.perObservation)],
          ["Opérations confirmées · estimées · inconnues", `${s.statuses.confirmed} · ${s.statuses.estimated} · ${s.statuses.unknown}`],
          ["Échecs et nouvelles tentatives", `${s.failures.operations} opérations · ${qty(s.failures.credits)} crédits · ${cad(s.failures.commercialCad)}`],
          ["Requêtes évitées par mutualisation", String(s.avoided.mutualized)], ["Lectures réutilisant des connaissances", String(s.avoided.reusedIdentifications)],
          ["Non rattaché à un ticket existant", `${d.unattributed.operations} opérations · ${qty(d.unattributed.credits)} crédits`],
          ["Utilisateurs actifs · payants · gratuits", `${d.users.active} · ${d.users.paying} · ${d.users.free}`],
          ["Partage commercial des relevés", d.sharing.commercial ? "Activé" : "Désactivé (droits non confirmés)"],
        ]} />
      </Card>
      <Card title="Par fournisseur"><Rows rows={buckets(s.byProvider)} /></Card>
      <Card title="Par moteur"><Rows rows={buckets(s.byEngine)} /></Card>
      <Card title="Par enseigne"><Rows rows={buckets(s.byMerchant)} /></Card>
      <Card title="Dépenses quotidiennes"><Rows rows={buckets(s.daily)} /></Card>
      <Card title="Soldes et prévisions">
        <Rows rows={d.providers.flatMap((p): [string, string][] => [
          [`${p.label} — solde`, `${qty(p.balance)} crédits`],
          [`${p.label} — vérification quotidienne complète`, `${qty(p.forecast.refreshCost)} crédits · ${p.forecast.daysLeft == null ? "autonomie inconnue" : `${p.forecast.daysLeft} jour(s) d'autonomie`}`],
          [`${p.label} — crédit au tarif ${p.referencePlan ?? "de référence"}`, p.commercialCadPerCredit == null ? "Tarif récurrent inconnu" : `${cad(p.commercialCadPerCredit, 5)}${p.fxConfirmed ? "" : " (taux de change à confirmer)"}`],
        ])} />
      </Card>
      <Card title="Projection par utilisateur et par mois">
        <p className="mb-3 text-sm text-muted-foreground">{d.assumptions.tickets} tickets × {d.assumptions.products} produits, surveillance quotidienne pendant {d.assumptions.watch_days} jours, sans mutualisation. Projection, pas une dépense réelle.</p>
        <Rows rows={d.projections.map((p): [string, string] => [`${p.provider} ${p.plan}`, `${cad(p.total, 2)} (identification ${cad(p.identification, 2)} · surveillance ${cad(p.watch, 2)})${p.sharingNeeded ? ` · plafond non démontré ; hypothèse théorique : au moins ${p.sharingNeeded} acheteurs par relevé` : " · identification seule au-dessus du plafond"}`])} />
      </Card>
      <Card title="Coût par ticket">
        <Rows rows={d.tickets.map((t): [string, string] => [`${t.merchant ?? "Enseigne inconnue"} · ${cad(t.total, 2)}`, `${qty(t.credits)} crédits (identification ${qty(t.identificationCredits)} · surveillance ${qty(t.watchCredits)}) · ${cad(t.commercialCad)} · payé ${cad(t.paidCad, 2)}`])} />
      </Card>
      <Card title="Coûts non récupérables"><ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">{d.unrecoverable.map((u) => <li key={u}>{u}</li>)}</ul></Card>
    </div>
  );
}
