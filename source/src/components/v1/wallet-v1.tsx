// Wallet et Accueil V1. Montants calculés par le serveur ; « reçu » = déclaré par le client ; rien de retirable.
import { BrandOfferTeaser, MyCouponsV1 } from "./protect-v1";
import { DollarBadge, ScanLinkButton, SloganHero } from "@/components/dealscan/design-b";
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
  return (
    <AppShell title={t("nav.wallet")}>
      {isError ? (
        <p role="alert" className="text-sm text-destructive">
          {t("wallet.unavailable")}
        </p>
      ) : isPending || !data ? (
        <Skeleton className="h-48 rounded-3xl" />
      ) : (
        <div data-testid="v1-wallet">
          <h2 className="mb-3 text-lg font-bold" data-testid="v1-wallet-section-savings">
            {t("v1.wallet.sectionSavings")}
          </h2>
          <div className="rounded-3xl bg-gradient-primary p-6 text-primary-foreground shadow-elegant">
            <p className="text-sm opacity-85">{t("v1.wallet.receivedTitle")}</p>
            <p
              className="mt-1 text-4xl font-extrabold tracking-tight"
              data-testid="v1-wallet-received"
            >
              {money(data.totals.receivedCents)}
            </p>
            <p className="mt-1 text-xs opacity-85">{t("v1.wallet.receivedNote")}</p>
            <p className="mt-3 text-xs opacity-80">{t("v1.wallet.withdrawable")}</p>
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
                title={t("v1.wallet.emptyTitle")}
                text={t("v1.wallet.emptyText")}
              />
            </div>
          )}
        </div>
      )}
      {/* Deux sections : « Économies » (ci-dessus) et « Coupons » (Price Protect simulé). */}
      <div className="mt-8">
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
