import { createFileRoute, Link } from "@tanstack/react-router";
import { BadgeCheck, Clock, HelpCircle, PiggyBank, Wallet as WalletIcon } from "lucide-react";
import { AppShell, EmptyState } from "@/components/dealscan/app-shell";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useServerFn } from "@tanstack/react-start";
import { computeWalletSummary, formatMoney } from "@/lib/wallet";
import { getMyWallet } from "@/lib/wallet.functions";
import { correctRefundReceived, getMyOpportunities, getMyReceivedRefunds } from "@/lib/opportunities.functions";

export const Route = createFileRoute("/wallet")({
  head: () => ({
    meta: [
      { title: "Wallet — DealScan" },
      { name: "description", content: "Vos remboursements potentiels, réclamations et économies." },
      { property: "og:title", content: "Wallet — DealScan" },
      { property: "og:description", content: "Suivez vos remboursements de différence de prix." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: WalletPage,
});

function WalletPage() {
  // Calculé par le serveur depuis les demandes et versements confirmés uniquement.
  const fetchWallet = useServerFn(getMyWallet);
  const { data, isError, isPending } = useQuery({ queryKey: ["wallet"], queryFn: () => fetchWallet() });
  const fetchFiches = useServerFn(getMyOpportunities);
  const fiches = useQuery({ queryKey: ["opportunities"], queryFn: () => fetchFiches() });
  const fetchReceived = useServerFn(getMyReceivedRefunds);
  const received = useQuery({ queryKey: ["received-refunds"], queryFn: () => fetchReceived() });
  const s = data ?? computeWalletSummary([]);
  const partial = (data?.reconciliationPendingCount ?? 0) > 0;
  const unavailable = isError || isPending || !data;
  return (
    <AppShell title="Wallet">
      {unavailable ? <p role="status" className="mb-3 text-sm text-muted-foreground">{isError ? "Solde temporairement indisponible. Réessayez." : "Calcul de vos économies…"}</p> : null}
      {partial ? <p role="alert" className="mb-3 text-sm text-warning">Certaines transactions nécessitent un rapprochement. Les montants affichés sont partiels et excluent les achats concernés.</p> : null}
      <div className="rounded-3xl bg-gradient-primary p-6 text-primary-foreground shadow-elegant">
        <p className="text-sm opacity-85">Total de vos économies</p>
        <p className="mt-1 text-4xl font-extrabold tracking-tight">{unavailable ? "—" : formatMoney(s.receivedCents)}</p>
        <p className="mt-1 text-xs opacity-85">Grâce à DealScan</p>
        <p className="mt-3 text-sm opacity-90">Montant potentiel restant à récupérer : {unavailable ? "—" : formatMoney(s.potentialCents)}</p>
        <p className="mt-1 text-xs opacity-80">Un montant potentiel n'est pas un remboursement reçu.</p>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Stat icon={BadgeCheck} label="Admissible" value={unavailable ? null : s.eligibleCents} tone="text-success" />
        <Stat icon={HelpCircle} label="À confirmer" value={unavailable ? null : s.toConfirmCents} tone="text-warning" />
        <Stat icon={Clock} label="Réclamations en cours" value={unavailable ? null : s.claimInProgressCents} tone="text-primary" />
        <Stat icon={PiggyBank} label="Remboursements reçus" value={unavailable ? null : s.receivedCents} tone="text-success" />
      </div>
      <h2 className="mb-3 mt-8 font-bold">Fiches de remboursement</h2>
      {fiches.data && fiches.data.length > 0 ? (
        <ul className="space-y-3">
          {fiches.data.map((f) => (
            <li key={f.id}>
              <Link to="/remboursements/$opportunityId" params={{ opportunityId: f.id }} className="block rounded-3xl border border-border bg-card p-4">
                <p className="truncate font-semibold">{f.title}</p>
                <p className="text-sm text-warning-foreground dark:text-warning">Remboursement potentiel — À confirmer en magasin · {formatMoney(Math.round(f.amount * 100), f.currency)}</p>
                <p className="text-xs text-muted-foreground">Compté dans le montant potentiel, pas dans vos économies tant que vous ne l'avez pas confirmé reçu.</p>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState icon={WalletIcon} title="Aucune opportunité pour l'instant" text="Dès qu'une baisse de prix vérifiée concerne l'un de vos tickets, une fiche apparaîtra ici." />
      )}
      {received.data && received.data.length > 0 ? (
        <>
          <h2 className="mb-3 mt-8 font-bold">Remboursements obtenus</h2>
          <ul className="space-y-3">
            {received.data.map((f) => (
              <li key={f.id} className="rounded-3xl border border-border bg-card p-4">
                <Link to="/remboursements/$opportunityId" params={{ opportunityId: f.id }} className="block">
                  <p className="truncate font-semibold">{f.title}</p>
                  <p className="text-sm text-success">Remboursement reçu · {formatMoney(Math.round(f.amount * 100), f.currency)}</p>
                  {f.receivedAt ? <p className="text-xs text-muted-foreground">Confirmé le {new Date(f.receivedAt).toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" })}</p> : null}
                </Link>
                <RefundCorrection id={f.id} amount={f.amount} currency={f.currency} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </AppShell>
  );
}

function Stat({ icon: Icon, label, value, tone }: { icon: typeof Clock; label: string; value: number | null; tone: string }) {
  return (
    <div className="rounded-3xl border border-border bg-card p-4">
      <Icon className={`h-5 w-5 ${tone}`} />
      <p className="mt-3 text-xl font-bold">{value === null ? "—" : formatMoney(value)}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

function RefundCorrection({ id, amount, currency }: { id: string; amount: number; currency: string }) {
  const queryClient = useQueryClient();
  const correct = useServerFn(correctRefundReceived);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const next = Number(value.trim().replace(/\s/g, "").replace(",", "."));
  const valid = Number.isFinite(next) && next > 0;
  const mutation = useMutation({
    mutationFn: () => correct({ data: { id, amount: Math.round(next * 100) / 100 } }),
    onSuccess: async (r) => {
      if (r.status === "corrected") toast.success(`Montant corrigé : ${formatMoney(Math.round(r.amount * 100), currency)}.`);
      else if (r.status === "unchanged") toast.info("Le montant est déjà celui-ci.");
      else if (r.status === "amount_too_high") toast.error(r.max != null ? `Montant trop élevé : au plus ${formatMoney(Math.round(r.max * 100), currency)} pour ce ticket.` : "Montant trop élevé pour ce ticket.");
      else if (r.status === "invalid_amount") toast.error("Indiquez un montant supérieur à 0.");
      else toast.error("Ce remboursement ne peut pas être modifié.");
      setOpen(false);
      await queryClient.invalidateQueries();
    },
    onError: () => toast.error("Correction impossible. Réessayez dans un instant."),
  });
  if (!open) {
    return <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => { setValue(amount.toFixed(2).replace(".", ",")); setOpen(true); }}>Modifier</Button>;
  }
  const field = `corrected-amount-${id}`;
  return (
    <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); if (valid && !mutation.isPending) mutation.mutate(); }}>
      <label htmlFor={field} className="block text-sm text-muted-foreground">Montant réellement reçu ({currency})</label>
      <Input id={field} inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!valid} />
      <div className="grid grid-cols-2 gap-2">
        <Button type="submit" disabled={!valid || mutation.isPending}>{mutation.isPending ? "Enregistrement…" : "Enregistrer"}</Button>
        <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => setOpen(false)}>Annuler</Button>
      </div>
    </form>
  );
}
