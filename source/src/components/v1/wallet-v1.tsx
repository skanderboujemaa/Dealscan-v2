// Wallet et Accueil V1. Montants calculés par le serveur ; « reçu » = déclaré par le client ; rien de retirable.
import { useState } from "react";
import { BrandOfferTeaser, MyCouponsV1 } from "./protect-v1";
import { listMyProtectV1 } from "@/lib/v1/protect-v1.functions";
import { DollarBadge, ScanLinkButton, SloganHero, Tiki } from "@/components/dealscan/design-b";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Wallet as WalletIcon } from "lucide-react";
import { AppShell, EmptyState } from "@/components/dealscan/app-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useLocale } from "@/hooks/use-locale";
import type { MessageKey } from "@/lib/i18n";
import { isPossible, POSSIBLE_STATUSES } from "@/lib/v1/wallet-v1";
import { getMyHomeV1, getMyWalletV1, type V1OpportunityLine } from "@/lib/v1/wallet-v1.functions";
import { ProofAddedBadge } from "./price-v1";

function OpportunityLine({ o }: { o: V1OpportunityLine }) {
  const { t, money, day } = useLocale();
  const body = (
    <>
      {isPossible(o.status) ? <DollarBadge size={46} /> : null}
      <span className="min-w-0 flex-1">
        <p className="truncate font-semibold">{o.item ?? "—"}</p>
        <p className={isPossible(o.status) ? "font-display text-lg" : "text-sm"}>
          {isPossible(o.status)
            ? t("v1.opportunity.title", { amount: money(o.potentialCents) })
            : t(`v1.status.${o.status}` as MessageKey, { amount: money(o.declaredCents ?? 0) })}
        </p>
        {o.proofAdded ? <ProofAddedBadge /> : null}
        {o.deadline && isPossible(o.status) ? (
          <p className="text-xs text-muted-foreground">
            {t("v1.wallet.deadline", { date: day(o.deadline) })}
          </p>
        ) : null}
      </span>
    </>
  );
  return o.receiptId ? (
    <Link
      to="/tickets/$receiptId"
      params={{ receiptId: o.receiptId }}
      className="ds-card flex items-center gap-3 p-4"
      aria-label={`${o.item ?? ""} — ${t("v1.wallet.openTicket")}`}
    >
      {body}
    </Link>
  ) : (
    <div className="ds-card flex items-center gap-3 p-4">{body}</div>
  );
}

// Remboursement en magasin uniquement : deux états. Les anciennes « demandes faites » restent dans le premier ;
// les opportunités refusées ou terminées ne sont pas listées (les données restent en base).
const GROUPS: { key: MessageKey; statuses: readonly string[]; note?: MessageKey }[] = [
  { key: "v1.wallet.groupToConfirm", statuses: POSSIBLE_STATUSES, note: "v1.wallet.potentialNote" },
  { key: "v1.wallet.groupReceived", statuses: ["refund_received"] },
];

/** Un seul chiffre principal (déclaré par vous) et la liste des opportunités, séparée par étape. */
export function V1WalletPage() {
  const { user } = useAuth();
  const { t, money } = useLocale();
  const get = useServerFn(getMyWalletV1);
  const { data, isPending, isError } = useQuery({
    queryKey: ["v1-wallet", user?.id],
    enabled: !!user,
    queryFn: () => get(),
  });
  // Deux onglets : « Économies » et « Coupons » (#coupons ouvre le second, ex. depuis l'écran « Bravo ! »).
  const [tab, setTab] = useState<"savings" | "coupons">(() =>
    typeof window !== "undefined" && window.location.hash === "#coupons" ? "coupons" : "savings",
  );
  const listCoupons = useServerFn(listMyProtectV1);
  const coupons = useQuery({
    queryKey: ["v1-protect", user?.id],
    enabled: !!user,
    queryFn: () => listCoupons(),
  });
  const couponCount = (coupons.data?.events ?? []).filter(
    (e) => e.reward?.status === "available",
  ).length;
  const tabCls = (on: boolean) =>
    `flex h-12 flex-1 items-center justify-center gap-2 rounded-full text-sm font-semibold transition-colors ${on ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`;
  return (
    <AppShell title={t("nav.wallet")}>
      <div
        role="tablist"
        aria-label={t("nav.wallet")}
        className="mb-5 flex gap-1 rounded-full border-2 border-border bg-card p-1"
      >
        <button
          type="button"
          role="tab"
          id="v1-tab-savings"
          aria-selected={tab === "savings"}
          aria-controls="v1-panel-savings"
          data-testid="v1-wallet-tab-savings"
          className={tabCls(tab === "savings")}
          onClick={() => setTab("savings")}
        >
          {t("v1.wallet.sectionSavings")}
        </button>
        <button
          type="button"
          role="tab"
          id="v1-tab-coupons"
          aria-selected={tab === "coupons"}
          aria-controls="v1-panel-coupons"
          data-testid="v1-wallet-tab-coupons"
          className={tabCls(tab === "coupons")}
          onClick={() => setTab("coupons")}
        >
          {t("v1.wallet.sectionCoupons")}
          {couponCount ? (
            <span
              className="inline-flex h-6 min-w-6 items-center justify-center rounded-full border-2 border-ds-ink bg-ds-yellow px-1.5 text-xs text-ds-ink"
              aria-label={t("v1.wallet.couponsCount", { count: couponCount })}
            >
              {couponCount}
            </span>
          ) : null}
        </button>
      </div>
      <div
        role="tabpanel"
        id="v1-panel-savings"
        aria-labelledby="v1-tab-savings"
        hidden={tab !== "savings"}
      >
        {isError ? (
          <p role="alert" className="text-sm text-destructive">
            {t("wallet.unavailable")}
          </p>
        ) : isPending || !data ? (
          <Skeleton className="h-48 rounded-3xl" />
        ) : (
          <div data-testid="v1-wallet">
            <h2 className="sr-only" data-testid="v1-wallet-section-savings">
              {t("v1.wallet.sectionSavings")}
            </h2>
            <div className="ds-hero relative p-6 pr-28">
              <Tiki size={84} coin className="absolute -top-6 right-3" />
              <p className="text-sm text-white">{t("v1.wallet.receivedTitle")}</p>
              <p
                className="mt-1 font-display text-[44px] leading-none text-white"
                data-testid="v1-wallet-received"
              >
                {money(data.totals.receivedCents)}
              </p>
              <p className="mt-2 text-xs text-white">{t("v1.wallet.receivedNote")}</p>
              <p className="mt-3 text-xs text-white">{t("v1.wallet.withdrawable")}</p>
            </div>
            <div
              className="mt-5 flex items-center gap-3 rounded-[20px] border-2 border-ds-yellow-dark bg-ds-yellow-soft p-3"
              data-testid="v1-wallet-tip"
            >
              <Tiki size={52} className="shrink-0" />
              <p className="text-sm text-ds-ink">{t("v1.wallet.tip")}</p>
            </div>
            {data.lines.length ? (
              GROUPS.map((g) => {
                const lines = data.lines.filter((o) => g.statuses.includes(o.status));
                if (!lines.length) return null;
                return (
                  <section
                    key={g.key}
                    className="mt-6"
                    data-testid={`v1-wallet-group-${g.statuses[0]!}`}
                  >
                    <h2 className="font-bold">{t(g.key)}</h2>
                    {g.note ? (
                      <p className="mb-2 text-xs text-muted-foreground">{t(g.note)}</p>
                    ) : null}
                    <ul className="mt-2 space-y-3">
                      {lines.map((o) => (
                        <li key={o.id}>
                          <OpportunityLine o={o} />
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })
            ) : (
              <div className="mt-6">
                <EmptyState
                  icon={WalletIcon}
                  mascot
                  title={t("v1.wallet.emptyTitle")}
                  text={t("v1.wallet.emptyText")}
                />
              </div>
            )}
          </div>
        )}
      </div>
      {/* Deux sections : « Économies » (ci-dessus) et « Coupons » (Price Protect simulé). */}
      <div
        role="tabpanel"
        id="v1-panel-coupons"
        aria-labelledby="v1-tab-coupons"
        hidden={tab !== "coupons"}
      >
        <MyCouponsV1 />
      </div>
    </AppShell>
  );
}

export function V1HomePage() {
  const { user } = useAuth();
  const { t, tn, money, day } = useLocale();
  const get = useServerFn(getMyHomeV1);
  const { data, isPending, isError } = useQuery({
    queryKey: ["v1-home", user?.id],
    enabled: !!user,
    queryFn: () => get(),
  });
  return (
    <AppShell title={t("nav.home")}>
      {isError ? (
        <p className="text-sm text-destructive" role="alert">
          {t("home.loadFailed")}
        </p>
      ) : isPending || !data ? (
        <Skeleton className="h-36 rounded-3xl" />
      ) : (
        <div className="space-y-5" data-testid="v1-home">
          <SloganHero action={<ScanLinkButton />} />
          <BrandOfferTeaser />
          <div className="grid grid-cols-2 gap-3">
            <section className="ds-card p-4">
              <h2 className="text-base">{t("home.receiptsTitle")}</h2>
              <p className="mt-1 font-display text-[28px] leading-none">{data.receipts}</p>
              <p className="mt-1 text-sm">{tn("home.receiptsCount", data.receipts)}</p>
              <p className="text-sm">{tn("home.watched", data.watched)}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {data.nextDeadline
                  ? t("v1.home.nextDeadline", { date: day(data.nextDeadline) })
                  : t("v1.home.noWatch")}
              </p>
              <Link
                to="/tickets"
                className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-primary"
              >
                {t("home.seeAll")}
              </Link>
            </section>
            <section className="ds-card p-4">
              <h2 className="text-base">{t("home.potentialTitle")}</h2>
              <p className="mt-1 text-sm" data-testid="v1-home-potential">
                {t("v1.home.potential", { amount: money(data.totals.potentialCents) })}
              </p>
              <p className="mt-1 text-sm" data-testid="v1-home-received">
                {t("v1.home.received", { amount: money(data.totals.receivedCents) })}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">{t("home.potentialNote")}</p>
              <Link
                to="/wallet"
                className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-primary"
              >
                {t("home.openWallet")}
              </Link>
            </section>
          </div>
          {data.toConfirm.length ? (
            <section className="space-y-3">
              <h2 className="text-lg">{t("v1.home.toConfirmTitle")}</h2>
              <ul className="space-y-3">
                {data.toConfirm.map((o) => (
                  <li key={o.id}>
                    <OpportunityLine o={o} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      )}
    </AppShell>
  );
}
