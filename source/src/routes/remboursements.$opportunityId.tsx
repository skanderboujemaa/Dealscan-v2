import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeft } from "lucide-react";
import { AppShell } from "@/components/dealscan/app-shell";
import { OriginalDocumentButton } from "@/components/dealscan/original-document";
import { Skeleton } from "@/components/ui/skeleton";
import { declareRefundReceived, getRefundOpportunity } from "@/lib/opportunities.functions";
import { OPPORTUNITY_TITLE, REASON_LABELS } from "@/lib/refund-opportunity";
import { formatMoney } from "@/lib/wallet";

export const Route = createFileRoute("/remboursements/$opportunityId")({
  head: () => ({
    meta: [
      { title: "Fiche de remboursement potentiel — DealScan" },
      { name: "description", content: "Montant potentiel, date limite de réclamation et justificatifs d'une baisse de prix détectée." },
      { property: "og:title", content: "Fiche de remboursement potentiel — DealScan" },
      { property: "og:description", content: "Montant potentiel, date limite et justificatifs." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: () => (
    <AppShell title="Fiche de remboursement">
      <OpportunityDetail />
    </AppShell>
  ),
});

const HISTORY_LABELS: Record<string, string> = { opened: "Baisse détectée", price_changed: "Nouveau prix relevé", ended: "Baisse terminée ou délai expiré", reopened: "Nouvelle baisse détectée", refunded: "Remboursement reçu déclaré", corrected: "Montant reçu corrigé" };
const fmtDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" });
const fmtDateTime = (iso: string) => new Date(iso).toLocaleString("fr-CA", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words">{value}</dd>
    </div>
  );
}

function OpportunityDetail() {
  const { opportunityId } = Route.useParams();
  const fetchOpportunity = useServerFn(getRefundOpportunity);
  const { data: o, isPending, error } = useQuery({ queryKey: ["opportunity", opportunityId], queryFn: () => fetchOpportunity({ data: { id: opportunityId } }) });
  if (isPending) return <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-3xl" />)}</div>;
  if (error) return <p className="text-sm text-destructive">Impossible de charger cette fiche. Réessayez dans un instant.</p>;
  if (!o) return <p className="text-sm text-muted-foreground">Fiche introuvable.</p>;
  const money = (v: number) => formatMoney(Math.round(v * 100), o.currency);
  const refunded = o.status === "refunded";
  const ended = o.status !== "to_confirm_in_store";
  const place = [o.proof.location, o.proof.store ? `magasin ${o.proof.store}` : null].filter(Boolean).join(", ");
  return (
    <div className="space-y-5">
      <Link to="/notifications" className="inline-flex items-center gap-1 text-sm text-muted-foreground"><ArrowLeft className="h-4 w-4" /> Notifications</Link>

      <section className="space-y-3 rounded-3xl border border-border bg-card p-4">
        {refunded ? (
          <span className="inline-block rounded-full bg-success/15 px-2.5 py-1 text-xs font-semibold text-success">Remboursement obtenu</span>
        ) : (
          <span className="inline-block rounded-full bg-warning/15 px-2.5 py-1 text-xs font-semibold text-warning-foreground dark:text-warning">
            {ended ? "Baisse terminée — fiche close" : OPPORTUNITY_TITLE}
          </span>
        )}
        <h2 className="text-lg font-semibold">{o.proof.title ?? o.proof.label ?? "Produit"}</h2>
        {refunded ? (
          <>
            <p className="text-3xl font-extrabold tracking-tight text-success">{money(o.receivedAmount ?? 0)}</p>
            <p className="text-xs text-muted-foreground">Montant que vous avez déclaré avoir reçu{o.receivedAt ? ` le ${fmtDateTime(o.receivedAt)}` : ""}. Il est compté dans votre Wallet. Montant potentiel estimé : {money(o.amount)}.</p>
          </>
        ) : (
          <>
            <p className="text-3xl font-extrabold tracking-tight text-warning-foreground dark:text-warning">{money(o.amount)}</p>
            <p className="text-xs text-muted-foreground">Montant potentiel, non reçu. Il n'entre pas dans votre Wallet tant que vous n'avez pas confirmé l'avoir reçu.</p>
          </>
        )}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          <Field label="Prix payé" value={money(o.paid)} />
          <Field label="Prix relevé" value={money(o.observed)} />
          <Field label="Quantité" value={o.quantity != null ? String(o.quantity) : "Non lue — montant minimal pour une unité"} />
          <Field label="Date limite de réclamation" value={fmtDate(o.claimDeadline)} />
          <Field label="Enseigne" value={o.receipt.merchant ?? "Inconnue"} />
          <Field label="Date d'achat" value={o.receipt.purchaseDate ? fmtDate(o.receipt.purchaseDate) : "Non lue"} />
        </dl>
      </section>

      {refunded ? null : <RefundConfirmation id={o.id} suggested={o.amount} currency={o.currency} />}

      <section className="space-y-2 rounded-3xl border border-border bg-card p-4">
        <h3 className="font-semibold">À confirmer avant de réclamer</h3>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {o.reasons.map((r) => <li key={r}>{REASON_LABELS[r] ?? r}</li>)}
        </ul>
      </section>

      <section className="space-y-3 rounded-3xl border border-border bg-card p-4">
        <h3 className="font-semibold">Justificatifs</h3>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          <Field label="Ligne du ticket" value={o.proof.label ?? "Non lue"} />
          <Field label="Total du ticket" value={o.receipt.total != null ? money(o.receipt.total) : "Non lu"} />
          <Field label="Code-barres du produit" value={o.proof.upc ?? "Non lu"} />
          <Field label="Fiche de l'enseigne" value={o.proof.itemId ? `${o.proof.site ?? ""} ${o.proof.itemId}`.trim() : "Inconnue"} />
          <Field label="Prix relevé le" value={o.proof.observedAt ? fmtDateTime(o.proof.observedAt) : "Inconnu"} />
          <Field label="Lieu du prix" value={place || "Non précisé"} />
          <Field label="Prix affiché avant" value={o.proof.wasPrice != null ? money(o.proof.wasPrice) : "Non indiqué"} />
          <Field label="Mention" value={o.proof.promotion ?? "Aucune"} />
        </dl>
        <div className="flex flex-wrap gap-x-4 gap-y-2 pt-1 text-sm">
          <OriginalDocumentButton path={o.receipt.storagePath} mimeType={o.receipt.mimeType} />
          {o.proof.url ? <a className="self-center font-medium text-primary underline" href={o.proof.url} target="_blank" rel="noreferrer">Voir le prix sur {o.proof.site ?? "le site de l'enseigne"}</a> : null}
        </div>
      </section>

      <section className="space-y-2 rounded-3xl border border-border bg-card p-4">
        <h3 className="font-semibold">Politique de l'enseigne</h3>
        {o.policy ? (
          <>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <Field label="Délai" value={o.policy.days != null ? `${o.policy.days} jours après l'achat` : "Inconnu"} />
              <Field label="Où réclamer" value={o.policy.claim ?? "Inconnu"} />
              <Field label="Conditions" value={o.policy.conditions == null ? "Inconnues" : o.policy.conditions.join(", ") || "Aucune"} />
              <Field label="Exclusions" value={o.policy.exclusions == null ? "Inconnues" : o.policy.exclusions.join(", ") || "Aucune"} />
            </dl>
            <Link to="/politiques/$policyId" params={{ policyId: o.policy.id }} className="inline-block text-sm font-medium text-primary underline">Consulter la politique complète</Link>
          </>
        ) : <p className="text-sm text-muted-foreground">Politique inconnue.</p>}
      </section>

      <section className="space-y-2 rounded-3xl border border-border bg-card p-4">
        <h3 className="font-semibold">Historique</h3>
        <ul className="space-y-1 text-sm text-muted-foreground">
          {o.history.map((h, i) => (
            <li key={`${h.at}-${i}`}>{fmtDateTime(h.at)} — {HISTORY_LABELS[h.event] ?? h.event}{h.price != null ? ` : ${money(h.price)}` : ""}{h.amount != null ? ` (potentiel ${money(h.amount)})` : ""}</li>
          ))}
        </ul>
      </section>

      <section className="space-y-2 rounded-3xl border border-border bg-card p-4 text-sm">
        <h3 className="font-semibold">Surveillance</h3>
        <p className="text-muted-foreground">
          {o.watching && o.watchUntil ? `La surveillance de ce produit continue jusqu'au ${fmtDate(o.watchUntil)}. Vous serez averti si le prix baisse encore.` : "La surveillance de ce produit est terminée."}
        </p>
        <Link to="/tickets/$receiptId" params={{ receiptId: o.receipt.id }} className="inline-block font-medium text-primary underline">Voir le ticket concerné</Link>
      </section>
    </div>
  );
}

function RefundConfirmation({ id, suggested, currency }: { id: string; suggested: number; currency: string }) {
  const queryClient = useQueryClient();
  const declare = useServerFn(declareRefundReceived);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(suggested.toFixed(2).replace(".", ","));
  const amount = Number(value.trim().replace(/\s/g, "").replace(",", "."));
  const valid = Number.isFinite(amount) && amount > 0;
  const mutation = useMutation({
    mutationFn: () => declare({ data: { id, amount: Math.round(amount * 100) / 100 } }),
    onSuccess: async (r) => {
      if (r.status === "refunded") toast.success(`Remboursement de ${formatMoney(Math.round(r.amount * 100), currency)} ajouté à votre Wallet.`);
      else if (r.status === "already_refunded") toast.info("Ce remboursement est déjà enregistré.");
      else if (r.status === "amount_too_high") toast.error(r.max != null ? `Montant trop élevé : au plus ${formatMoney(Math.round(r.max * 100), currency)} pour ce ticket.` : "Montant trop élevé pour ce ticket.");
      else if (r.status === "invalid_amount") toast.error("Indiquez un montant supérieur à 0.");
      else toast.error("Fiche introuvable.");
      await queryClient.invalidateQueries();
    },
    onError: () => toast.error("Enregistrement impossible. Réessayez dans un instant."),
  });
  return (
    <section className="space-y-3 rounded-3xl border border-border bg-card p-4">
      <h3 className="font-semibold">Avez-vous été remboursé ?</h3>
      {open ? (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (valid && !mutation.isPending) mutation.mutate(); }}>
          <label htmlFor="received-amount" className="block text-sm text-muted-foreground">Montant réellement reçu ({currency})</label>
          <Input id="received-amount" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!valid} />
          <div className="grid grid-cols-2 gap-2">
            <Button type="submit" disabled={!valid || mutation.isPending}>{mutation.isPending ? "Enregistrement…" : "Confirmer le montant"}</Button>
            <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => setOpen(false)}>Annuler</Button>
          </div>
        </form>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Button type="button" onClick={() => setOpen(true)}>J'ai été remboursé</Button>
          <Button type="button" variant="outline" onClick={() => toast.info("La fiche reste en attente.")}>Pas encore remboursé</Button>
        </div>
      )}
    </section>
  );
}
