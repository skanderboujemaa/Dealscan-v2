import { createFileRoute, Link } from "@tanstack/react-router";
import { V1FrozenPage } from "@/components/v1/frozen-v1";
import { useAppMode } from "@/hooks/use-app-mode";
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
import { useLocale } from "@/hooks/use-locale";
import { pageTitle, translate } from "@/lib/i18n";

export const Route = createFileRoute("/remboursements/$opportunityId")({
  head: ({ match: { context: { locale } } }) => ({
    meta: [
      { title: pageTitle(locale, "refund.metaTitle") },
      { name: "description", content: translate(locale, "refund.metaDescription") },
      { property: "og:title", content: pageTitle(locale, "refund.metaTitle") },
      { property: "og:description", content: translate(locale, "refund.metaDescription") },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: RefundPageRoute,
});

// V1 : page de l'ancien moteur, gelée (rien n'est supprimé, aucune fonction ancienne n'est appelée).
function RefundPageRoute() {
  const mode = useAppMode();
  if (!mode.ready) return null;
  return mode.dataModel === "v1" ? <V1FrozenPage /> : <RefundPage />;
}

function RefundPage() {
  const { t } = useLocale();
  return (
    <AppShell title={t("refund.pageTitle")}>
      <OpportunityDetail />
    </AppShell>
  );
}

const FULL_DATE_TIME: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" };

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
  const { t, tn, locale, code, day, dateTime, money: fmt } = useLocale();
  const fmtDate = (d: string) => day(d);
  const fmtDateTime = (iso: string) => dateTime(iso, FULL_DATE_TIME);
  const { data: o, isPending, error } = useQuery({ queryKey: ["opportunity", opportunityId], queryFn: () => fetchOpportunity({ data: { id: opportunityId } }) });
  if (isPending) return <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-3xl" />)}</div>;
  if (error) return <p className="text-sm text-destructive">{t("refund.loadFailed")}</p>;
  if (!o) return <p className="text-sm text-muted-foreground">{t("refund.notFound")}</p>;
  const money = (v: number) => fmt(Math.round(v * 100), o.currency);
  const refunded = o.status === "refunded";
  const ended = o.status !== "to_confirm_in_store";
  const place = [o.proof.location, o.proof.store ? t("refund.store", { store: o.proof.store }) : null].filter(Boolean).join(", ");
  return (
    <div className="space-y-5">
      <Link to="/notifications" className="inline-flex items-center gap-1 text-sm text-muted-foreground"><ArrowLeft className="h-4 w-4" /> {t("nav.notifications")}</Link>

      <section className="space-y-3 rounded-3xl border border-border bg-card p-4">
        {refunded ? (
          <span className="inline-block rounded-full bg-success/15 px-2.5 py-1 text-xs font-semibold text-success">{t("refund.obtained")}</span>
        ) : (
          <span className="inline-block rounded-full bg-warning/15 px-2.5 py-1 text-xs font-semibold text-warning-foreground dark:text-warning">
            {ended ? t("refund.endedClosed") : t("opportunity.title")}
          </span>
        )}
        <h2 className="text-lg font-semibold">{o.proof.title ?? o.proof.label ?? t("refund.product")}</h2>
        {refunded ? (
          <>
            <p className="text-3xl font-extrabold tracking-tight text-success">{money(o.receivedAmount ?? 0)}</p>
            <p className="text-xs text-muted-foreground">{o.receivedAt ? t("refund.declaredOn", { date: fmtDateTime(o.receivedAt) }) : t("refund.declared")} {t("refund.countedInWallet", { amount: money(o.amount) })}</p>
          </>
        ) : (
          <>
            <p className="text-3xl font-extrabold tracking-tight text-warning-foreground dark:text-warning">{money(o.amount)}</p>
            <p className="text-xs text-muted-foreground">{t("refund.potentialNote")}</p>
          </>
        )}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          <Field label={t("refund.paid")} value={money(o.paid)} />
          <Field label={t("refund.observed")} value={money(o.observed)} />
          <Field label={t("refund.quantity")} value={o.quantity != null ? String(o.quantity) : t("refund.quantityUnknown")} />
          <Field label={t("refund.deadline")} value={fmtDate(o.claimDeadline)} />
          <Field label={t("refund.merchant")} value={o.receipt.merchant ?? t("common.unknownF")} />
          <Field label={t("refund.purchaseDate")} value={o.receipt.purchaseDate ? fmtDate(o.receipt.purchaseDate) : t("common.notReadF")} />
        </dl>
      </section>

      {refunded ? null : <RefundConfirmation id={o.id} suggested={o.amount} currency={o.currency} />}

      <section className="space-y-2 rounded-3xl border border-border bg-card p-4">
        <h3 className="font-semibold">{t("refund.toConfirmTitle")}</h3>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {o.reasons.map((r) => <li key={r}>{code("reason", r)}</li>)}
        </ul>
      </section>

      <section className="space-y-3 rounded-3xl border border-border bg-card p-4">
        <h3 className="font-semibold">{t("refund.evidence")}</h3>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          <Field label={t("refund.receiptLine")} value={o.proof.label ?? t("common.notReadF")} />
          <Field label={t("refund.receiptTotal")} value={o.receipt.total != null ? money(o.receipt.total) : t("common.notRead")} />
          <Field label={t("refund.barcode")} value={o.proof.upc ?? t("common.notRead")} />
          <Field label={t("refund.merchantRecord")} value={o.proof.itemId ? `${o.proof.site ?? ""} ${o.proof.itemId}`.trim() : t("common.unknownF")} />
          <Field label={t("refund.observedAt")} value={o.proof.observedAt ? fmtDateTime(o.proof.observedAt) : t("common.unknown")} />
          <Field label={t("refund.place")} value={place || t("refund.notSpecified")} />
          <Field label={t("refund.wasPrice")} value={o.proof.wasPrice != null ? money(o.proof.wasPrice) : t("refund.notIndicated")} />
          <Field label={t("refund.mention")} value={o.proof.promotion ?? t("common.none")} />
        </dl>
        <div className="flex flex-wrap gap-x-4 gap-y-2 pt-1 text-sm">
          <OriginalDocumentButton path={o.receipt.storagePath} mimeType={o.receipt.mimeType} />
          {o.proof.url ? <a className="self-center font-medium text-primary underline" href={o.proof.url} target="_blank" rel="noreferrer">{t("refund.seePrice", { site: o.proof.site ?? t("refund.retailerSite") })}</a> : null}
        </div>
      </section>

      <section className="space-y-2 rounded-3xl border border-border bg-card p-4">
        <h3 className="font-semibold">{t("refund.policy")}</h3>
        {o.policy ? (
          <>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <Field label={t("policy.delay")} value={o.policy.days != null ? tn("refund.daysAfter", o.policy.days) : t("common.unknown")} />
              <Field label={t("policy.claim")} value={o.policy.claim ?? t("common.unknown")} />
              <Field label={t("policy.conditions")} value={o.policy.conditions == null ? t("common.unknownPl") : o.policy.conditions.join(", ") || t("common.none")} />
              <Field label={t("policy.exclusions")} value={o.policy.exclusions == null ? t("common.unknownPl") : o.policy.exclusions.join(", ") || t("common.none")} />
            </dl>
            <Link to="/politiques/$policyId" params={{ policyId: o.policy.id }} className="inline-block text-sm font-medium text-primary underline">{t("refund.fullPolicy")}</Link>
          </>
        ) : <p className="text-sm text-muted-foreground">{t("refund.policyUnknown")}</p>}
      </section>

      <section className="space-y-2 rounded-3xl border border-border bg-card p-4">
        <h3 className="font-semibold">{t("refund.history")}</h3>
        <ul className="space-y-1 text-sm text-muted-foreground">
          {o.history.map((h, i) => (
            <li key={`${h.at}-${i}`}>{fmtDateTime(h.at)} — {code("history", h.event)}{h.price != null ? t("refund.historyPrice", { price: money(h.price) }) : ""}{h.amount != null ? t("refund.historyPotential", { amount: money(h.amount) }) : ""}</li>
          ))}
        </ul>
      </section>

      <section className="space-y-2 rounded-3xl border border-border bg-card p-4 text-sm">
        <h3 className="font-semibold">{t("refund.monitoring")}</h3>
        <p className="text-muted-foreground">
          {o.watching && o.watchUntil ? t("refund.watchingUntil", { date: fmtDate(o.watchUntil) }) : t("refund.watchEnded")}
        </p>
        <Link to="/tickets/$receiptId" params={{ receiptId: o.receipt.id }} className="inline-block font-medium text-primary underline">{t("refund.seeReceipt")}</Link>
      </section>
    </div>
  );
}

function RefundConfirmation({ id, suggested, currency }: { id: string; suggested: number; currency: string }) {
  const queryClient = useQueryClient();
  const declare = useServerFn(declareRefundReceived);
  const { t, locale: lang, money } = useLocale();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(lang === "fr" ? suggested.toFixed(2).replace(".", ",") : suggested.toFixed(2));
  const amount = Number(value.trim().replace(/\s/g, "").replace(",", "."));
  const valid = Number.isFinite(amount) && amount > 0;
  const mutation = useMutation({
    mutationFn: () => declare({ data: { id, amount: Math.round(amount * 100) / 100 } }),
    onSuccess: async (r) => {
      if (r.status === "refunded") toast.success(t("refund.added", { amount: money(Math.round(r.amount * 100), currency) }));
      else if (r.status === "already_refunded") toast.info(t("refund.already"));
      else if (r.status === "amount_too_high") toast.error(r.max != null ? t("wallet.tooHighMax", { amount: money(Math.round(r.max * 100), currency) }) : t("wallet.tooHigh"));
      else if (r.status === "invalid_amount") toast.error(t("wallet.invalidAmount"));
      else toast.error(t("refund.notFound"));
      await queryClient.invalidateQueries();
    },
    onError: () => toast.error(t("refund.saveFailed")),
  });
  return (
    <section className="space-y-3 rounded-3xl border border-border bg-card p-4">
      <h3 className="font-semibold">{t("refund.question")}</h3>
      {open ? (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (valid && !mutation.isPending) mutation.mutate(); }}>
          <label htmlFor="received-amount" className="block text-sm text-muted-foreground">{t("wallet.actualReceived", { currency })}</label>
          <Input id="received-amount" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!valid} />
          <div className="grid grid-cols-2 gap-2">
            <Button type="submit" disabled={!valid || mutation.isPending}>{mutation.isPending ? t("common.saving") : t("refund.confirmAmount")}</Button>
            <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
          </div>
        </form>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Button type="button" onClick={() => setOpen(true)}>{t("refund.yes")}</Button>
          <Button type="button" variant="outline" onClick={() => toast.info(t("refund.stillPending"))}>{t("refund.notYet")}</Button>
        </div>
      )}
    </section>
  );
}
