import { createFileRoute, Link, notFound, type ErrorComponentProps } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, CheckCircle2, ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { AppShell } from "@/components/dealscan/app-shell";
import { policiesQuery } from "@/lib/policies.queries";
import { CHANNEL_LABELS, POLICY_STATUS_LABELS, describeBool } from "@/lib/policy-schema";

export const Route = createFileRoute("/politiques/$policyId")({
  loader: async ({ context, params }) => {
    const all = await context.queryClient.ensureQueryData(policiesQuery);
    const p = all.find((x) => x.id === params.policyId);
    if (!p) throw notFound();
    return { merchant: p.merchant };
  },
  head: ({ loaderData }) => ({
    meta: loaderData
      ? [
          { title: `Politique d'ajustement de prix ${loaderData.merchant} — DealScan` },
          { name: "description", content: `Délais, conditions, exclusions et procédure d'ajustement de prix chez ${loaderData.merchant}.` },
          { property: "og:title", content: `Politique ${loaderData.merchant} — DealScan` },
          { property: "og:description", content: `Ajustement de prix chez ${loaderData.merchant}.` },
          { property: "og:type", content: "article" },
          { name: "twitter:card", content: "summary_large_image" },
        ]
      : [{ title: "Politique — DealScan" }, { name: "robots", content: "noindex" }],
  }),
  errorComponent: ({ error }: ErrorComponentProps) => (
    <AppShell><p className="text-sm text-destructive">{error instanceof Error ? "Impossible de charger cette politique." : ""}</p></AppShell>
  ),
  notFoundComponent: () => (
    <AppShell><p>Cette politique n'existe pas.</p><Link to="/politiques" className="text-primary">Retour aux politiques</Link></AppShell>
  ),
  component: PolicyDetail,
});

const UNKNOWN = <span className="italic text-muted-foreground">Inconnu</span>;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] gap-3 py-3 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}

function List({ items, empty }: { items: string[] | null | undefined; empty: string }) {
  if (items == null) return <p className="text-sm italic text-muted-foreground">{empty}</p>;
  if (items.length === 0) return <p className="text-sm text-muted-foreground">Aucune indiquée</p>;
  return <ul className="space-y-1.5 text-sm">{items.map((i) => <li key={i} className="flex gap-2"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-60" />{i}</li>)}</ul>;
}

function PolicyDetail() {
  const { policyId } = Route.useParams();
  const { data } = useSuspenseQuery(policiesQuery);
  const p = data.find((x) => x.id === policyId);
  if (!p) return null;
  const d = p.data;
  const st = POLICY_STATUS_LABELS[p.status];
  const warn = st?.tone !== "success";
  const startLabel = d.start === "purchase" ? "à partir de l'achat" : d.start === "delivery" ? "à partir de la livraison" : d.start ? `à partir de : ${d.start}` : "";

  return (
    <AppShell>
      <Link to="/politiques" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />Politiques</Link>
      <h1 className="text-2xl font-extrabold tracking-tight">{p.merchant}</h1>
      <div className={`mt-3 flex gap-2 rounded-2xl p-3 text-sm ${warn ? "bg-warning/12 text-foreground" : "bg-success/12"}`}>
        {warn ? <AlertTriangle className="h-5 w-5 shrink-0 text-warning" /> : <CheckCircle2 className="h-5 w-5 shrink-0 text-success" />}
        <span>{warn ? "Politique documentée mais certains points restent à confirmer auprès de l'enseigne." : "Portée de la politique confirmée par nos sources officielles."}</span>
      </div>

      <section className="mt-5 rounded-3xl border border-border bg-card px-5">
        <dl className="divide-y divide-border">
          <Row label="Ajustement après achat">{describeBool(d.post_purchase)}</Row>
          <Row label="Délai">{d.days != null ? `${d.days} jours ${startLabel}` : UNKNOWN}</Row>
          <Row label="Canaux">{d.channels && d.channels.length > 0 ? d.channels.map((c) => CHANNEL_LABELS[c] ?? c).join(", ") : UNKNOWN}</Row>
          <Row label="Baisse de son propre prix">{describeBool(d.own_price)}</Row>
          <Row label="Prix d'un concurrent">{describeBool(d.competitor_price)}</Row>
          <Row label="Produits périssables">{describeBool(d.perishables)}</Row>
          <Row label="Mode de remboursement">{d.refund_method ?? UNKNOWN}</Row>
          <Row label="Où réclamer">{d.claim ?? UNKNOWN}</Row>
          <Row label="Date de vérification">{p.reviewDate ? new Date(p.reviewDate + "T12:00:00").toLocaleDateString("fr-CA", { dateStyle: "long" }) : UNKNOWN}</Row>
        </dl>
      </section>

      <section className="mt-4 rounded-3xl border border-border bg-card p-5">
        <h2 className="mb-3 font-bold">Conditions</h2>
        <List items={d.conditions} empty="Conditions inconnues" />
      </section>
      <section className="mt-4 rounded-3xl border border-border bg-card p-5">
        <h2 className="mb-3 font-bold text-destructive">Exclusions</h2>
        <List items={d.exclusions} empty="Exclusions inconnues — ne signifie pas qu'il n'y en a aucune" />
      </section>
      {d.notes ? (
        <section className="mt-4 rounded-3xl border border-warning/40 bg-warning/10 p-5 text-sm">
          <h2 className="mb-1 font-bold">À noter</h2>
          {d.notes}
        </section>
      ) : null}
      <section className="mt-4 rounded-3xl border border-border bg-card p-5">
        <h2 className="mb-3 font-bold">Sources officielles</h2>
        {(d.source_urls ?? []).length === 0 ? UNKNOWN : (
          <ul className="space-y-2 text-sm">
            {(d.source_urls ?? []).map((u) => (
              <li key={u}><a href={u} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 break-all text-primary hover:underline"><ExternalLink className="h-3.5 w-3.5 shrink-0" />{new URL(u).hostname}</a></li>
            ))}
          </ul>
        )}
      </section>
    </AppShell>
  );
}
