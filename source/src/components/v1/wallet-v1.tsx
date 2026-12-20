// Wallet et Accueil V1. Montants calculés par le serveur ; « reçu » = déclaré par le client ; rien de retirable.
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Clock, HelpCircle, PiggyBank, ScanLine, Wallet as WalletIcon } from "lucide-react";
import { AppShell, EmptyState } from "@/components/dealscan/app-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useLocale } from "@/hooks/use-locale";
import type { MessageKey } from "@/lib/i18n";
import { getMyHomeV1, getMyWalletV1, type V1OpportunityLine } from "@/lib/v1/wallet-v1.functions";

function Stat({
  icon: Icon,
  label,
  value,
  tone,
  testId,
}: {
  icon: typeof Clock;
  label: string;
  value: number;
  tone: string;
  testId: string;
}) {
  const { money } = useLocale();
  return (
    <div className="rounded-3xl border border-border bg-card p-4" data-testid={testId}>
      <Icon className={`h-5 w-5 ${tone}`} />
      <p className="mt-3 text-xl font-bold">{money(value)}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

function OpportunityLine({ o }: { o: V1OpportunityLine }) {
  const { t, money, day } = useLocale();
  const body = (
    <>
      <p className="truncate font-semibold">{o.item ?? "—"}</p>
      <p className="text-sm">
        {o.status === "to_confirm" || o.status === "eligible"
          ? t("v1.opportunity.title", { amount: money(o.potentialCents) })
          : t(`v1.status.${o.status}` as MessageKey, { amount: money(o.declaredCents ?? 0) })}
      </p>
      {o.deadline ? (
        <p className="text-xs text-muted-foreground">
          {t("v1.wallet.deadline", { date: day(o.deadline) })}
        </p>
      ) : null}
    </>
  );
  return o.receiptId ? (
    <Link
      to="/tickets/$receiptId"
      params={{ receiptId: o.receiptId }}
      className="block rounded-3xl border border-border bg-card p-4"
      aria-label={`${o.item ?? ""} — ${t("v1.wallet.openTicket")}`}
    >
      {body}
    </Link>
  ) : (
    <div className="rounded-3xl border border-border bg-card p-4">{body}</div>
  );
}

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
          <div className="rounded-3xl bg-gradient-primary p-6 text-primary-foreground shadow-elegant">
            <p className="text-sm opacity-85">{t("v1.wallet.receivedTitle")}</p>
            <p
              className="mt-1 text-4xl font-extrabold tracking-tight"
              data-testid="v1-wallet-received"
            >
              {money(data.totals.receivedCents)}
            </p>
            <p className="mt-1 text-xs opacity-85">{t("v1.wallet.receivedNote")}</p>
            <p className="mt-3 text-sm opacity-90">
              {t("v1.wallet.potential", { amount: money(data.totals.potentialCents) })}
            </p>
            <p className="mt-1 text-xs opacity-80">{t("v1.wallet.potentialNote")}</p>
            <p className="mt-3 text-xs opacity-80">{t("v1.wallet.withdrawable")}</p>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-3">
            <Stat
              icon={HelpCircle}
              label={t("v1.wallet.toConfirm")}
              value={data.totals.toConfirmCents + data.totals.eligibleCents}
              tone="text-warning"
              testId="v1-wallet-to-confirm"
            />
            <Stat
              icon={Clock}
              label={t("v1.wallet.claimInProgress")}
              value={data.totals.claimInProgressCents}
              tone="text-primary"
              testId="v1-wallet-in-progress"
            />
            <Stat
              icon={PiggyBank}
              label={t("v1.wallet.received")}
              value={data.totals.receivedCents}
              tone="text-success"
              testId="v1-wallet-received-stat"
            />
          </div>
          <h2 className="mb-3 mt-8 font-bold">{t("v1.wallet.linesTitle")}</h2>
          {data.lines.length ? (
            <ul className="space-y-3" data-testid="v1-wallet-lines">
              {data.lines.map((o) => (
                <li key={o.id}>
                  <OpportunityLine o={o} />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              icon={WalletIcon}
              title={t("v1.wallet.emptyTitle")}
              text={t("v1.wallet.emptyText")}
            />
          )}
        </div>
      )}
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
        <div className="space-y-4" data-testid="v1-home">
          <section className="rounded-3xl border border-border bg-card p-5">
            <h2 className="font-semibold">{t("home.receiptsTitle")}</h2>
            <p className="mt-1 text-sm">{tn("home.receiptsCount", data.receipts)}</p>
            <p className="text-sm">{tn("home.watched", data.watched)}</p>
            <p className="text-xs text-muted-foreground">
              {data.nextDeadline
                ? t("v1.home.nextDeadline", { date: day(data.nextDeadline) })
                : t("v1.home.noWatch")}
            </p>
            <div className="mt-3 flex gap-3 text-sm font-semibold">
              <Link to="/" className="inline-flex items-center gap-1 text-primary">
                <ScanLine className="h-4 w-4" />
                {t("home.scan")}
              </Link>
              <Link to="/tickets" className="text-primary">
                {t("home.seeAll")}
              </Link>
            </div>
          </section>
          <section className="rounded-3xl border border-border bg-card p-5">
            <h2 className="font-semibold">{t("home.potentialTitle")}</h2>
            <p className="mt-1 text-sm" data-testid="v1-home-potential">
              {t("v1.home.potential", { amount: money(data.totals.potentialCents) })}
            </p>
            <p className="text-sm" data-testid="v1-home-received">
              {t("v1.home.received", { amount: money(data.totals.receivedCents) })}
            </p>
            <p className="text-xs text-muted-foreground">{t("home.potentialNote")}</p>
            <Link to="/wallet" className="mt-3 inline-block text-sm font-semibold text-primary">
              {t("home.openWallet")}
            </Link>
          </section>
          {data.toConfirm.length ? (
            <section className="space-y-3">
              <h2 className="font-semibold">{t("v1.home.toConfirmTitle")}</h2>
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
