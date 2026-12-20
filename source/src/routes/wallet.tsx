import { createFileRoute, Link } from "@tanstack/react-router";
import { BadgeCheck, Clock, HelpCircle, PiggyBank, Wallet as WalletIcon } from "lucide-react";
import { AppShell, EmptyState } from "@/components/dealscan/app-shell";
import { V1WalletPage } from "@/components/v1/wallet-v1";
import { useAppMode } from "@/hooks/use-app-mode";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useServerFn } from "@tanstack/react-start";
import { computeWalletSummary } from "@/lib/wallet";
import { getMyWallet } from "@/lib/wallet.functions";
import { useLocale } from "@/hooks/use-locale";
import { pageTitle, translate } from "@/lib/i18n";
import { correctRefundReceived, getMyOpportunities, getMyReceivedRefunds } from "@/lib/opportunities.functions";

export const Route = createFileRoute("/wallet")({
  head: ({ match: { context: { locale } } }) => ({
    meta: [
      { title: pageTitle(locale, "wallet.metaTitle") },
      { name: "description", content: translate(locale, "wallet.metaDescription") },
      { property: "og:title", content: pageTitle(locale, "wallet.metaTitle") },
      { property: "og:description", content: translate(locale, "wallet.metaDescription") },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: WalletPageRoute,
});

/** V1 si le serveur le dit, sinon l'ancien moteur (gelé). */
function WalletPageRoute() {
  const mode = useAppMode();
  if (!mode.ready) return null;
  return mode.dataModel === "v1" ? <V1WalletPage /> : <WalletPage />;
}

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
  const { t, money, date } = useLocale();
  return (
    <AppShell title={t("nav.wallet")}>
      {unavailable ? <p role="status" className="mb-3 text-sm text-muted-foreground">{isError ? t("wallet.unavailable") : t("wallet.loading")}</p> : null}
      {partial ? <p role="alert" className="mb-3 text-sm text-warning">{t("wallet.partial")}</p> : null}
      <div className="rounded-3xl bg-gradient-primary p-6 text-primary-foreground shadow-elegant">
        <p className="text-sm opacity-85">{t("wallet.totalSavings")}</p>
        <p className="mt-1 text-4xl font-extrabold tracking-tight">{unavailable ? "—" : money(s.receivedCents)}</p>
        <p className="mt-1 text-xs opacity-85">{t("wallet.thanks")}</p>
        <p className="mt-3 text-sm opacity-90">{t("wallet.potentialLeft", { amount: unavailable ? "—" : money(s.potentialCents) })}</p>
        <p className="mt-1 text-xs opacity-80">{t("wallet.potentialNotReceived")}</p>
        <p className="mt-3 text-xs opacity-80">{t("wallet.withdrawable", { amount: money(0) })} · {t("wallet.withdrawDisabled")}</p>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Stat icon={BadgeCheck} label={t("wallet.eligible")} value={unavailable ? null : s.eligibleCents} tone="text-success" />
        <Stat icon={HelpCircle} label={t("wallet.toConfirm")} value={unavailable ? null : s.toConfirmCents} tone="text-warning" />
        <Stat icon={Clock} label={t("wallet.claimsInProgress")} value={unavailable ? null : s.claimInProgressCents} tone="text-primary" />
        <Stat icon={PiggyBank} label={t("wallet.received")} value={unavailable ? null : s.receivedCents} tone="text-success" />
      </div>
      <h2 className="mb-3 mt-8 font-bold">{t("wallet.fichesTitle")}</h2>
      {fiches.data && fiches.data.length > 0 ? (
        <ul className="space-y-3">
          {fiches.data.map((f) => (
            <li key={f.id}>
              <Link to="/remboursements/$opportunityId" params={{ opportunityId: f.id }} className="block rounded-3xl border border-border bg-card p-4">
                <p className="truncate font-semibold">{f.title}</p>
                <p className="text-sm text-warning-foreground dark:text-warning">{t("wallet.fichePotential", { amount: money(Math.round(f.amount * 100), f.currency) })}</p>
                <p className="text-xs text-muted-foreground">{t("wallet.ficheNote")}</p>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState icon={WalletIcon} title={t("wallet.emptyTitle")} text={t("wallet.emptyText")} />
      )}
      {received.data && received.data.length > 0 ? (
        <>
          <h2 className="mb-3 mt-8 font-bold">{t("wallet.obtainedTitle")}</h2>
          <ul className="space-y-3">
            {received.data.map((f) => (
              <li key={f.id} className="rounded-3xl border border-border bg-card p-4">
                <Link to="/remboursements/$opportunityId" params={{ opportunityId: f.id }} className="block">
                  <p className="truncate font-semibold">{f.title}</p>
                  <p className="text-sm text-success">{t("wallet.receivedLine", { amount: money(Math.round(f.amount * 100), f.currency) })}</p>
                  {f.receivedAt ? <p className="text-xs text-muted-foreground">{t("wallet.confirmedOn", { date: date(f.receivedAt) })}</p> : null}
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
  const { money } = useLocale();
  return (
    <div className="rounded-3xl border border-border bg-card p-4">
      <Icon className={`h-5 w-5 ${tone}`} />
      <p className="mt-3 text-xl font-bold">{value === null ? "—" : money(value)}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

function RefundCorrection({ id, amount, currency }: { id: string; amount: number; currency: string }) {
  const queryClient = useQueryClient();
  const correct = useServerFn(correctRefundReceived);
  const { t, money, locale } = useLocale();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const next = Number(value.trim().replace(/\s/g, "").replace(",", "."));
  const valid = Number.isFinite(next) && next > 0;
  const mutation = useMutation({
    mutationFn: () => correct({ data: { id, amount: Math.round(next * 100) / 100 } }),
    onSuccess: async (r) => {
      if (r.status === "corrected") toast.success(t("wallet.corrected", { amount: money(Math.round(r.amount * 100), currency) }));
      else if (r.status === "unchanged") toast.info(t("wallet.unchanged"));
      else if (r.status === "amount_too_high") toast.error(r.max != null ? t("wallet.tooHighMax", { amount: money(Math.round(r.max * 100), currency) }) : t("wallet.tooHigh"));
      else if (r.status === "invalid_amount") toast.error(t("wallet.invalidAmount"));
      else toast.error(t("wallet.notEditable"));
      setOpen(false);
      await queryClient.invalidateQueries();
    },
    onError: () => toast.error(t("wallet.correctionFailed")),
  });
  if (!open) {
    return <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => { setValue(locale === "fr" ? amount.toFixed(2).replace(".", ",") : amount.toFixed(2)); setOpen(true); }}>{t("common.edit")}</Button>;
  }
  const field = `corrected-amount-${id}`;
  return (
    <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); if (valid && !mutation.isPending) mutation.mutate(); }}>
      <label htmlFor={field} className="block text-sm text-muted-foreground">{t("wallet.actualReceived", { currency })}</label>
      <Input id={field} inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!valid} />
      <div className="grid grid-cols-2 gap-2">
        <Button type="submit" disabled={!valid || mutation.isPending}>{mutation.isPending ? t("common.saving") : t("common.save")}</Button>
        <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
      </div>
    </form>
  );
}
