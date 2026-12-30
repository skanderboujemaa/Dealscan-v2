// Wallet et Accueil V1. Montants calculés par le serveur ; « reçu » = déclaré par le client ; rien de retirable.
import { BrandOfferTeaser, MyCouponsV1 } from "./protect-v1";
import { DMark, LogoGlyph, ProductThumb, StoreBadge } from "@/components/dealscan/brand-d";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ChevronRight, ChevronUp, Wallet as WalletIcon } from "lucide-react";
import { AppShell, EmptyState } from "@/components/dealscan/app-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useLocale } from "@/hooks/use-locale";
import { firstName } from "@/lib/display-name";
import { listMyReceiptsV1 } from "@/lib/v1/receipts-v1.functions";
import type { MessageKey } from "@/lib/i18n";
import { isPossible, POSSIBLE_STATUSES } from "@/lib/v1/wallet-v1";
import { getMyHomeV1, getMyWalletV1, type V1OpportunityLine } from "@/lib/v1/wallet-v1.functions";
import { ProofAddedBadge } from "./price-v1";

/** Dates courtes des maquettes : « 13 déc. » et « 15 déc. 2026 ». */
const SHORT_DAY: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
export const SHORT_DATE: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
};

function OpportunityLine({ o }: { o: V1OpportunityLine }) {
  const { t, money, day } = useLocale();
  const possible = isPossible(o.status);
  const body = (
    <>
      <ProductThumb name={o.item} size={48} />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 break-words text-[15px] font-bold leading-tight">
          {o.item ?? "—"}
        </span>
        <span className={possible ? "block text-[15px] font-bold text-primary" : "block text-sm"}>
          {possible
            ? t("v1.opportunity.title", { amount: money(o.potentialCents) })
            : t(`v1.status.${o.status}` as MessageKey, { amount: money(o.declaredCents ?? 0) })}
        </span>
        {o.proofAdded ? <ProofAddedBadge /> : null}
        {o.deadline && possible ? (
          <span className="block text-[13px] text-muted-foreground">
            {t("v1.wallet.deadline", { date: day(o.deadline, SHORT_DATE) })}
          </span>
        ) : null}
      </span>
      <ChevronRight
        className="h-5 w-5 shrink-0 text-foreground"
        strokeWidth={2.6}
        aria-hidden="true"
      />
    </>
  );
  const cls = "ds-card flex items-center gap-3 p-3 pr-2";
  return o.receiptId ? (
    <Link
      to="/tickets/$receiptId"
      params={{ receiptId: o.receiptId }}
      className={cls}
      aria-label={`${o.item ?? ""} — ${t("v1.wallet.openTicket")}`}
    >
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

// Remboursement en magasin uniquement : deux états. Les anciennes « demandes faites » restent dans le premier ;
// les opportunités refusées ou terminées ne sont pas listées (les données restent en base).
// Phase 10 : les remboursements déclarés viennent en premier, sous le titre « Remboursements obtenus ».
const GROUPS: {
  key: MessageKey;
  statuses: readonly string[];
  note?: MessageKey;
  heading?: MessageKey;
}[] = [
  {
    key: "v1.wallet.groupReceived",
    statuses: ["refund_received"],
    heading: "v1.wallet.refundsTitle",
    note: "v1.wallet.refundsNote",
  },
  { key: "v1.wallet.groupToConfirm", statuses: POSSIBLE_STATUSES, note: "v1.wallet.potentialNote" },
];

/** Ligne « Remboursement reçu » (maquette) : enseigne, date déclarée, pastille verte. Reçu = déclaré par vous. */
function RefundLine({ o, merchant }: { o: V1OpportunityLine; merchant: string | null }) {
  const { t, money, day } = useLocale();
  const amount = money(o.declaredCents ?? 0);
  const body = (
    <>
      <StoreBadge name={merchant} size={52} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[17px] font-bold leading-tight">
          {merchant ?? t("tickets.unknownMerchant")}
        </span>
        <span className="mt-0.5 block truncate text-[13.5px] leading-snug text-muted-foreground">
          {t("v1.wallet.refundLineNoDate")}
          {o.declaredAt ? (
            <span className="block">{day(o.declaredAt.slice(0, 10), SHORT_DATE)}</span>
          ) : null}
        </span>
        {o.proofAdded ? <ProofAddedBadge /> : null}
      </span>
      <span
        className="shrink-0 rounded-full bg-ds-success-soft px-2 py-1.5 text-[15px] font-bold leading-none text-ds-success-text"
        data-testid="v1-refund-pill"
        aria-label={t("v1.wallet.refundAria", { amount })}
      >
        +{amount}
      </span>
      <ChevronRight
        className="h-5 w-5 shrink-0 text-foreground"
        strokeWidth={2.6}
        aria-hidden="true"
      />
    </>
  );
  const cls = "ds-card flex items-center gap-2.5 p-3 pr-2";
  return o.receiptId ? (
    <Link
      to="/tickets/$receiptId"
      params={{ receiptId: o.receiptId }}
      className={cls}
      aria-label={`${merchant ?? ""} — ${t("v1.wallet.openTicket")}`}
    >
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** Carte violette (montant déclaré par vous + potentiel restant), puis les remboursements, puis les coupons. */
export function V1WalletPage() {
  const { user } = useAuth();
  const { t, money } = useLocale();
  const get = useServerFn(getMyWalletV1);
  const { data, isPending, isError } = useQuery({
    queryKey: ["v1-wallet", user?.id],
    enabled: !!user,
    queryFn: () => get(),
  });
  const merchants = useReceiptMerchants();
  return (
    <AppShell title={t("nav.wallet")} accent={t("nav.wallet")}>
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
          <div
            className="ds-hero relative min-h-[228px] overflow-hidden px-6 pb-6 pt-5"
            data-testid="v1-wallet-card"
          >
            {/* Le D de la maquette, à droite, traversé par le même faisceau animé (coupé par reduced-motion). */}
            <span className="pointer-events-none absolute right-[-18px] top-1/2 -translate-y-1/2">
              <DMark size={132} tone="card" />
            </span>
            <div className="relative flex items-center gap-1.5 text-[19px] font-bold text-white">
              <LogoGlyph />
              DealScan
            </div>
            <p className="relative mt-5 text-[11px] text-white/85">
              {t("v1.wallet.receivedTitle")}
            </p>
            <p
              className="relative mt-1 text-[32px] font-bold leading-none tracking-tight text-white"
              data-testid="v1-wallet-received"
            >
              {money(data.totals.receivedCents)}
            </p>
            <div className="relative mt-3 w-[46%] border-t border-white/45 pt-3">
              <p className="text-[14px] text-white">{t("v1.wallet.remaining")}</p>
              <p
                className="text-[20px] font-bold leading-tight text-white"
                data-testid="v1-wallet-remaining"
              >
                {money(data.totals.potentialCents)}
              </p>
            </div>
          </div>
          {data.lines.length ? (
            GROUPS.map((g) => {
              const lines = data.lines.filter((o) => g.statuses.includes(o.status));
              if (!lines.length) return null;
              const received = g.statuses[0] === "refund_received";
              return (
                <section
                  key={g.key}
                  className="mt-7"
                  data-testid={`v1-wallet-group-${g.statuses[0]!}`}
                >
                  <h2
                    className={
                      received
                        ? "text-[23px] font-bold leading-tight"
                        : "text-[17px] font-bold leading-tight"
                    }
                  >
                    {t(g.heading ?? g.key)}
                  </h2>
                  {g.note ? (
                    <p className="text-[11px] leading-snug text-muted-foreground">{t(g.note)}</p>
                  ) : null}
                  <ul className="mt-3 space-y-2.5">
                    {lines.map((o) => (
                      <li key={o.id}>
                        {received ? (
                          <RefundLine
                            o={o}
                            merchant={o.receiptId ? (merchants.get(o.receiptId) ?? null) : null}
                          />
                        ) : (
                          <OpportunityLine o={o} />
                        )}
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
          {/* Mentions obligatoires, en petit, sous les listes (pas dans la carte de la maquette). */}
          <p
            className="mt-5 text-[11px] leading-snug text-muted-foreground"
            data-testid="v1-wallet-notes"
          >
            {t("v1.wallet.receivedNote")} {t("v1.wallet.withdrawable")}{" "}
            {t("v1.wallet.remainingNote")}
          </p>
        </div>
      )}
      {/* Coupons (Price Protect simulé) : sous le Wallet ; #coupons y mène (écran « Bravo ! »). */}
      <section id="coupons" className="mt-8 scroll-mt-24" data-testid="v1-wallet-coupons">
        <h2 className="mb-3 text-[23px] font-bold">{t("v1.wallet.couponsTitle")}</h2>
        <MyCouponsV1 />
      </section>
    </AppShell>
  );
}

/** Enseigne de chaque ticket, lue dans la liste « Mes tickets » déjà chargée (même requête, même cache). */
export function useReceiptMerchants() {
  const { user } = useAuth();
  const list = useServerFn(listMyReceiptsV1);
  const q = useQuery({
    queryKey: ["v1-receipts", user?.id],
    enabled: !!user,
    queryFn: () => list(),
  });
  const map = new Map<string, string | null>();
  for (const r of q.data ?? []) map.set(r.id, r.merchant ?? r.merchantRaw);
  return map;
}

/** Ligne « À confirmer en magasin » de l'accueil (maquette) : photo, produit, enseigne, date, potentiel. */
function ToConfirmCard({ o, merchant }: { o: V1OpportunityLine; merchant: string | null }) {
  const { t, money, day } = useLocale();
  const body = (
    <>
      <ProductThumb name={o.item} size={56} />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 break-words text-[16px] font-bold leading-tight">
          {o.item ?? "—"}
        </span>
        <span className="mt-0.5 block truncate text-[15px] leading-snug text-foreground">
          {merchant ?? t("tickets.unknownMerchant")}
        </span>
        {o.deadline ? (
          <span className="block text-[13px] leading-snug text-muted-foreground">
            {t("v1.home.before", { date: day(o.deadline, SHORT_DAY) })}
          </span>
        ) : null}
      </span>
      <span
        className="shrink-0 rounded-full bg-ds-yellow-soft px-2.5 py-1.5 text-[16px] font-bold leading-none text-primary"
        data-testid="v1-home-potential-pill"
        aria-label={t("v1.home.potentialAria", { amount: money(o.potentialCents) })}
      >
        {t("v1.home.potentialPill", { amount: money(o.potentialCents) })}
      </span>
      <ChevronRight
        className="h-5 w-5 shrink-0 text-foreground"
        strokeWidth={2.6}
        aria-hidden="true"
      />
    </>
  );
  const cls = "ds-card flex items-center gap-3 p-2.5 pr-2";
  return o.receiptId ? (
    <Link
      to="/tickets/$receiptId"
      params={{ receiptId: o.receiptId }}
      className={cls}
      data-testid="v1-home-to-confirm-card"
    >
      {body}
    </Link>
  ) : (
    <div className={cls} data-testid="v1-home-to-confirm-card">
      {body}
    </div>
  );
}

export function V1HomePage() {
  const { user } = useAuth();
  const { t, money } = useLocale();
  const navigate = useNavigate();
  const get = useServerFn(getMyHomeV1);
  const { data, isPending, isError } = useQuery({
    queryKey: ["v1-home", user?.id],
    enabled: !!user,
    queryFn: () => get(),
  });
  const merchants = useReceiptMerchants();
  const name = firstName(user);
  return (
    <AppShell>
      <h1
        className="text-[30px] font-medium leading-tight tracking-tight"
        data-testid="v1-home-hello"
      >
        {t("home.hello")}
        {name ? (
          <>
            {" "}
            <span className="font-bold text-primary">{name}</span>
          </>
        ) : null}
      </h1>
      {/* Le grand D est le bouton de scan : il ouvre l'onglet Scanner. */}
      <button
        type="button"
        data-testid="v1-home-scan"
        aria-label={t("home.scanAria")}
        onClick={() => void navigate({ to: "/" })}
        className="mx-auto mt-10 flex w-full flex-col items-center rounded-[28px] pb-3 pt-2 text-foreground transition hover:bg-accent/60"
      >
        <DMark size={150} />
        <ChevronUp className="mt-1 h-6 w-6 text-primary" strokeWidth={2.4} aria-hidden="true" />
        <span className="mt-0.5 text-[19px] font-semibold">{t("home.tapToScan")}</span>
      </button>
      {isError ? (
        <p className="mt-4 text-sm text-destructive" role="alert">
          {t("home.loadFailed")}
        </p>
      ) : isPending || !data ? (
        <Skeleton className="mt-6 h-28 rounded-3xl" />
      ) : (
        <div className="mt-14 space-y-5" data-testid="v1-home">
          {data.toConfirm.length ? (
            <section
              className="ds-soft -mx-2 space-y-2.5 px-2 pb-2 pt-3"
              data-testid="v1-home-to-confirm"
            >
              <div className="flex items-center gap-2 px-1.5">
                <h2 className="text-[19px] font-bold">{t("v1.home.toConfirmShort")}</h2>
                <span
                  className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-ds-yellow px-1.5 text-sm font-bold text-primary"
                  aria-label={t("v1.home.toConfirmCount", { count: data.toConfirm.length })}
                >
                  {data.toConfirm.length}
                </span>
              </div>
              <ul className="space-y-2">
                {data.toConfirm.map((o) => (
                  <li key={o.id}>
                    <ToConfirmCard
                      o={o}
                      merchant={o.receiptId ? (merchants.get(o.receiptId) ?? null) : null}
                    />
                  </li>
                ))}
              </ul>
              <p
                className="px-1.5 text-[11px] leading-snug text-muted-foreground"
                data-testid="v1-home-potential"
              >
                {t("v1.home.potential", { amount: money(data.totals.potentialCents) })} ·{" "}
                {t("home.potentialNote")}
              </p>
            </section>
          ) : null}
          <BrandOfferTeaser />
        </div>
      )}
    </AppShell>
  );
}
