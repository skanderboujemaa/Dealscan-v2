import { CostControlCenter } from "@/components/dealscan/cost-control-center";
import { V1FrozenPage } from "@/components/v1/frozen-v1";
import { useAppMode } from "@/hooks/use-app-mode";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { AppShell, EmptyState } from "@/components/dealscan/app-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { getCostDashboard } from "@/lib/cost.functions";
import { useLocale } from "@/hooks/use-locale";
import { intlLocale, translate, type Locale, type MessageKey } from "@/lib/i18n";

export const Route = createFileRoute("/admin/couts")({
  head: ({ match: { context: { locale } } }) => ({ meta: [{ title: translate(locale, "cost.metaTitle") }, { name: "robots", content: "noindex" }] }),
  component: CostPageRoute,
});

// V1 : page de l'ancien moteur, gelée (rien n'est supprimé, aucune fonction ancienne n'est appelée).
function CostPageRoute() {
  const mode = useAppMode();
  if (!mode.ready) return null;
  return mode.dataModel === "v1" ? <V1FrozenPage /> : <CostPage />;
}

function CostPage() {
  const { t } = useLocale();
  return (
    <AppShell title={t("cost.title")}>
      <CostDashboard />
    </AppShell>
  );
}

const formatters = (locale: Locale) => {
  const unknown = translate(locale, "cost.unknown");
  return {
    cad: (v: number | null | undefined, digits = 4) => (v == null ? unknown : new Intl.NumberFormat(intlLocale(locale), { style: "currency", currency: "CAD", minimumFractionDigits: 2, maximumFractionDigits: digits }).format(v)),
    qty: (v: number | null | undefined) => (v == null ? unknown : new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: 2 }).format(v)),
  };
};
const ALERT_TONES = { ok: "text-success", watch: "text-warning", risk: "text-warning", ceiling: "text-destructive", unknown: "text-muted-foreground" } as const;

function Card({ title, children }: { title: string; children: ReactNode }) {
  return <section className="rounded-3xl border border-border bg-card p-4"><h2 className="mb-3 text-base font-bold">{title}</h2>{children}</section>;
}
function Rows({ rows }: { rows: [string, string][] }) {
  return <dl className="space-y-2 text-sm">{rows.map(([k, v]) => <div key={k} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3"><dt className="min-w-0 text-muted-foreground">{k}</dt><dd className="text-right font-medium">{v}</dd></div>)}</dl>;
}

function CostDashboard() {
  const fetchDashboard = useServerFn(getCostDashboard);
  const { data, isPending, error, refetch, isFetching } = useQuery({ queryKey: ["admin", "costs"], queryFn: () => fetchDashboard() });
  const { t, locale, code } = useLocale();
  const { cad, qty } = formatters(locale);
  if (isPending) return <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-32 rounded-3xl" />)}</div>;
  if (error) return <p className="text-sm text-destructive">{t("cost.loadFailed")}</p>;
  if (!data.allowed) return <EmptyState icon={ShieldAlert} title={t("cost.restrictedTitle")} text={t("cost.restrictedText")} />;
  const d = data.dashboard; const s = d.summary; const alertLabel = t(`cost.alert.${s.alert}` as MessageKey); const alertTone = ALERT_TONES[s.alert];
  const buckets = (list: typeof s.byProvider): [string, string][] => list.map((b) => [code("cost.bucketKey", b.key), t("cost.bucket", { credits: qty(b.credits), commercial: b.unknown > 0 && b.commercialCad === 0 ? t("cost.unknownCost") : cad(b.commercialCad), paid: cad(b.paidCad, 2) })]);
  return (
    <div className="space-y-4">
      <CostControlCenter rows={d.costRows} generatedAt={d.generatedAt} onRefresh={() => { void refetch(); }} refreshing={isFetching} />
      <Card title={t("cost.ocrCapTitle")}>
        {d.ocrBudget ? <><Rows rows={[
          [t("cost.dailyLimit"), d.ocrBudget.dailyLimit === null ? t("cost.notConfigured") : qty(d.ocrBudget.dailyLimit)],
          [t("cost.reservationsUsed"), qty(d.ocrBudget.used)], [t("cost.resetAt"), d.ocrBudget.resetAt],
          [t("cost.alertLabel"), code("cost.ocrAlert", d.ocrBudget.alert)],
        ]} />{d.ocrBudget.dailyLimit !== null && <progress className="mt-3 w-full" max={Math.max(1, d.ocrBudget.dailyLimit)} value={d.ocrBudget.dailyLimit === 0 ? 1 : Math.min(d.ocrBudget.used, d.ocrBudget.dailyLimit)} />}</> : <p className="text-sm text-muted-foreground">{t("cost.capUnknown")}</p>}
        <p className="mt-2 text-xs text-muted-foreground">{t("cost.capNote")}</p>
      </Card>
      <Card title={t("cost.registryTitle", { month: s.month })}>
        <p className="mb-3 text-xs text-muted-foreground">{t("cost.registryNote")}</p>
        {d.persistentOcr ? <Rows rows={[
          [t("cost.reg.reserved"), qty(d.persistentOcr.reserved)], [t("cost.reg.completed"), qty(d.persistentOcr.completed)],
          [t("cost.reg.unresolved"), qty(d.persistentOcr.unresolved)], [t("cost.reg.unknownBilling"), qty(d.persistentOcr.unknownBilling)],
          [t("cost.reg.confirmed"), cad(d.persistentOcr.confirmedCad)], [t("cost.reg.estimated"), cad(d.persistentOcr.estimatedCad)],
          [t("cost.reg.inputTokens"), qty(d.persistentOcr.inputTokens)], [t("cost.reg.outputTokens"), qty(d.persistentOcr.outputTokens)],
          [t("cost.reg.missingUsage"), qty(d.persistentOcr.missingUsage)],
        ]} /> : <p className="text-sm text-muted-foreground">{t("cost.registryUnavailable")}</p>}
      </Card>
      <Card title={t("cost.telemetryTitle")}><Rows rows={d.ocrTelemetry.filter(x => x.model !== null).map((x,i): [string,string] => [[x.day, x.model, i+1].join(" · "), t("cost.telemetryRow", { calls: qty(x.calls), usage: x.usage && typeof x.usage === "object" ? JSON.stringify(x.usage) : t("cost.tokensUnknown") })])} /></Card>
      <Card title={t("cost.perUserTitle", { month: s.month })}>
        <p className="text-3xl font-extrabold">{cad(s.perUserMonth)}{s.partial ? <span className="text-base font-semibold text-muted-foreground"> {t("cost.minimum")}</span> : null}</p>
        <p className={`mt-1 text-sm font-semibold ${alertTone}`}>{alertLabel}</p>
        <p className="mt-2 text-sm text-muted-foreground">{t("cost.thresholds", { watch: cad(d.thresholds.watch, 2), risk: cad(d.thresholds.risk, 2), ceiling: cad(d.thresholds.ceiling, 2), subscription: cad(d.assumptions.subscription_cad, 2) })}{s.partial ? ` ${t("cost.partialNote")}` : null}</p>
      </Card>
      <Card title={t("cost.monthTitle")}>
        <Rows rows={[
          [t("cost.m.credits"), qty(s.credits)], [t("cost.m.paid"), cad(s.paidCad, 2)], [t("cost.m.commercial"), cad(s.commercialCad)],
          [t("cost.m.perTicket"), cad(s.perTicket)], [t("cost.m.perProduct"), cad(s.perIdentifiedProduct)], [t("cost.m.perObservation"), cad(s.perObservation)],
          [t("cost.m.statuses"), [s.statuses.confirmed, s.statuses.estimated, s.statuses.unknown].join(" · ")],
          [t("cost.m.failures"), t("cost.m.failuresValue", { operations: s.failures.operations, credits: qty(s.failures.credits), amount: cad(s.failures.commercialCad) })],
          [t("cost.m.mutualized"), String(s.avoided.mutualized)], [t("cost.m.reused"), String(s.avoided.reusedIdentifications)],
          [t("cost.m.unattributed"), t("cost.m.unattributedValue", { operations: d.unattributed.operations, credits: qty(d.unattributed.credits) })],
          [t("cost.m.users"), [d.users.active, d.users.paying, d.users.free].join(" · ")],
          [t("cost.m.sharing"), d.sharing.commercial ? t("cost.sharingOn") : t("cost.sharingOff")],
        ]} />
      </Card>
      <Card title={t("cost.byProvider")}><Rows rows={buckets(s.byProvider)} /></Card>
      <Card title={t("cost.byEngine")}><Rows rows={buckets(s.byEngine)} /></Card>
      <Card title={t("cost.byMerchant")}><Rows rows={buckets(s.byMerchant)} /></Card>
      <Card title={t("cost.daily")}><Rows rows={buckets(s.daily)} /></Card>
      <Card title={t("cost.balancesTitle")}>
        <Rows rows={d.providers.flatMap((p): [string, string][] => [
          [t("cost.p.balance", { provider: p.label }), t("cost.credits", { n: qty(p.balance) })],
          [t("cost.p.refresh", { provider: p.label }), t("cost.p.refreshValue", { credits: qty(p.forecast.refreshCost), autonomy: p.forecast.daysLeft == null ? t("cost.p.autonomyUnknown") : t("cost.p.autonomy", { days: p.forecast.daysLeft }) })],
          [t("cost.p.rate", { provider: p.label, plan: p.referencePlan ?? t("cost.p.referencePlan") }), p.commercialCadPerCredit == null ? t("cost.p.rateUnknown") : cad(p.commercialCadPerCredit, 5) + (p.fxConfirmed ? "" : t("cost.p.fxToConfirm"))],
        ])} />
      </Card>
      <Card title={t("cost.projectionTitle")}>
        <p className="mb-3 text-sm text-muted-foreground">{t("cost.projectionNote", { tickets: d.assumptions.tickets, products: d.assumptions.products, days: d.assumptions.watch_days })}</p>
        <Rows rows={d.projections.map((p): [string, string] => [`${p.provider} ${p.plan}`, t("cost.projectionRow", { total: cad(p.total, 2), identification: cad(p.identification, 2), watch: cad(p.watch, 2) }) + (p.sharingNeeded ? t("cost.projectionSharing", { n: p.sharingNeeded }) : t("cost.projectionIdOnly"))])} />
      </Card>
      <Card title={t("cost.ticketTitle")}>
        <Rows rows={d.tickets.map((r): [string, string] => [[r.merchant ?? t("cost.unknownMerchant"), cad(r.total, 2)].join(" · "), t("cost.ticketRow", { credits: qty(r.credits), identification: qty(r.identificationCredits), watch: qty(r.watchCredits), commercial: cad(r.commercialCad), paid: cad(r.paidCad, 2) })])} />
      </Card>
      <Card title={t("cost.unrecoverableTitle")}><ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">{d.unrecoverable.map((u) => <li key={u}>{code("cost.unrecoverable", u)}</li>)}</ul></Card>
    </div>
  );
}
