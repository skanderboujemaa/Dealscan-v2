// Écrans Tickets et Détail du ticket sur le schéma V1. Tout vient du serveur ; rien n'est calculé ici.
import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeft, Camera, ChevronRight, FlaskConical, Receipt } from "lucide-react";
import { toast } from "sonner";
import { EmptyState } from "@/components/dealscan/app-shell";
import { StoreBadge } from "@/components/dealscan/brand-d";
import { getMyWalletV1 } from "@/lib/v1/wallet-v1.functions";
import { isPossible } from "@/lib/v1/wallet-v1";
import { OriginalDocumentButton } from "@/components/dealscan/original-document";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppMode } from "@/hooks/use-app-mode";
import { useAuth } from "@/hooks/use-auth";
import { useLocale } from "@/hooks/use-locale";
import type { MessageKey } from "@/lib/i18n";
import {
  analyzeMyReceiptV1,
  deleteMyReceiptV1,
  getMyReceiptV1,
  listMyReceiptsV1,
} from "@/lib/v1/receipts-v1.functions";
import { policyText } from "@/lib/v1/policy-text";
import { ItemPriceV1, SimulationTools } from "./price-v1";
import { ScanSheet } from "@/components/dealscan/scan-sheet";
import {
  canRetakePhoto,
  receiptFailureKey,
  receiptStatusKey,
  receiptStatusTone,
} from "./checks-v1";

// Phase 9 : « Lecture terminée » en vert doux ; tout autre statut (ticket reçu, lecture impossible...) en
// bleu-gris neutre (plus d'orange). Le choix du ton reste receiptStatusTone (inchangé).
const STATUS_TONE = {
  success: "ds-chip ds-chip-success",
  warning: "ds-chip ds-chip-neutral",
} as const;

function SimulatedBadge({ compact = false }: { compact?: boolean }) {
  const { t } = useLocale();
  if (compact)
    return (
      <span
        data-testid="simulated-badge"
        className="inline-flex items-center gap-1 text-[11px] text-muted-foreground"
      >
        <FlaskConical className="h-3 w-3" aria-hidden="true" />
        {t("v1.simulatedBadge")}
      </span>
    );
  return (
    <span data-testid="simulated-badge" className="ds-chip bg-secondary text-secondary-foreground">
      <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
      {t("v1.simulatedBadge")}
    </span>
  );
}

function AnalyzeButton({ receiptId }: { receiptId: string }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const analyze = useServerFn(analyzeMyReceiptV1);
  const m = useMutation({
    mutationFn: () => analyze({ data: { receiptId } }),
    onSuccess: (r) => {
      if (r.status === "ocr_unavailable") toast.error(t("v1.analyzeUnavailable"));
      else toast.success(t("v1.analyzed"));
      void qc.invalidateQueries({ queryKey: ["v1-receipts"] });
      void qc.invalidateQueries({ queryKey: ["v1-receipt", receiptId] });
    },
    onError: () => toast.error(t("common.error")),
  });
  return (
    <Button
      size="sm"
      variant="outline"
      className="relative z-10"
      disabled={m.isPending}
      onClick={() => m.mutate()}
    >
      {t("v1.analyzeNow")}
    </Button>
  );
}

type TicketFilter = "all" | "watched" | "toConfirm";
const FILTERS: { key: TicketFilter; label: MessageKey }[] = [
  { key: "all", label: "v1.tickets.filterAll" },
  { key: "watched", label: "v1.tickets.filterWatched" },
  { key: "toConfirm", label: "v1.tickets.filterToConfirm" },
];

/** Potentiel « à confirmer » de chaque ticket, lu dans le Wallet déjà calculé par le serveur (même cache). */
function usePotentialByReceipt() {
  const { user } = useAuth();
  const get = useServerFn(getMyWalletV1);
  const q = useQuery({ queryKey: ["v1-wallet", user?.id], enabled: !!user, queryFn: () => get() });
  const map = new Map<string, number>();
  for (const o of q.data?.lines ?? [])
    if (o.receiptId && isPossible(o.status))
      map.set(o.receiptId, (map.get(o.receiptId) ?? 0) + o.potentialCents);
  return map;
}

export function V1TicketList() {
  const { user } = useAuth();
  const { t, money, day, date } = useLocale();
  const list = useServerFn(listMyReceiptsV1);
  const { data, isPending, error } = useQuery({
    queryKey: ["v1-receipts", user?.id],
    enabled: !!user,
    queryFn: () => list(),
  });
  const potentials = usePotentialByReceipt();
  const [filter, setFilter] = useState<TicketFilter>("all");
  if (isPending)
    return (
      <div className="space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-24 rounded-3xl" />
        ))}
      </div>
    );
  if (error) return <p className="text-sm text-destructive">{t("tickets.loadFailed")}</p>;
  if (data.length === 0)
    return (
      <EmptyState icon={Receipt} title={t("tickets.emptyTitle")} text={t("tickets.emptyText")} />
    );
  const shown = data.filter((r) =>
    filter === "all"
      ? true
      : filter === "watched"
        ? r.watched > 0
        : (potentials.get(r.id) ?? 0) > 0,
  );
  return (
    <div className="space-y-4">
      <div
        role="group"
        aria-label={t("v1.tickets.filters")}
        className="flex justify-between gap-2"
        data-testid="v1-ticket-filters"
      >
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            aria-pressed={filter === f.key}
            data-testid={`v1-ticket-filter-${f.key}`}
            onClick={() => setFilter(f.key)}
            className={`h-11 whitespace-nowrap rounded-[12px] px-3.5 text-[15px] font-semibold tracking-tight transition-colors ${f.key === "all" ? "min-w-[84px]" : "flex-1"} ${filter === f.key ? "bg-ds-button text-white shadow-[0_4px_12px_rgba(96,16,236,0.25)]" : "border border-border bg-card text-foreground hover:bg-accent"}`}
          >
            {t(f.label)}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p
          className="ds-card p-4 text-sm text-muted-foreground"
          data-testid="v1-ticket-filter-empty"
        >
          {t("v1.tickets.filterEmpty")}
        </p>
      ) : (
        <ul className="space-y-3" data-testid="v1-ticket-list">
          {shown.map((r) => {
            const potential = potentials.get(r.id) ?? 0;
            const name = r.merchant ?? r.merchantRaw;
            return (
              <li
                key={r.id}
                className="relative ds-card px-3.5 pb-3 pt-3.5"
                data-testid="v1-ticket-card"
              >
                <div className="flex items-start gap-3">
                  <StoreBadge name={name} size={56} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <Link
                          to="/tickets/$receiptId"
                          params={{ receiptId: r.id }}
                          className="block truncate text-[18px] font-bold leading-tight after:absolute after:inset-0 after:rounded-[20px]"
                        >
                          {r.merchant ?? t("tickets.unknownMerchant")}
                        </Link>
                        <p className="text-[15px] leading-snug text-muted-foreground">
                          {r.purchaseDate
                            ? day(r.purchaseDate, {
                                day: "numeric",
                                month: "short",
                                year: "numeric",
                              })
                            : t("tickets.importedOn", {
                                date: date(r.createdAt, { day: "numeric", month: "long" }),
                              })}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                        {r.totalCents != null ? (
                          <span className="text-[19px] font-bold leading-none">
                            {money(r.totalCents, r.currency)}
                          </span>
                        ) : null}
                        <ChevronRight className="h-5 w-5" strokeWidth={2.6} aria-hidden="true" />
                      </div>
                    </div>
                    {r.failureCode ? (
                      <p className="text-xs text-muted-foreground">
                        {t(receiptFailureKey(r.status, r.failureCode))}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1.5">
                      {potential > 0 ? (
                        <span
                          className="ds-chip ds-chip-watch px-3 py-1 text-[14px]"
                          data-testid="v1-receipt-chip-to-confirm"
                        >
                          {t("v1.tickets.chipToConfirm")}
                        </span>
                      ) : r.watched > 0 ? (
                        <span
                          className="ds-chip ds-chip-watch px-3 py-1 text-[14px]"
                          data-testid="v1-receipt-chip-watched"
                        >
                          {t("v1.tickets.chipWatched")}
                        </span>
                      ) : (
                        <span
                          data-testid="v1-receipt-status"
                          className={STATUS_TONE[receiptStatusTone(r.status, r.failureCode)]}
                        >
                          {t(receiptStatusKey(r.status, r.failureCode))}
                        </span>
                      )}
                      {r.simulated ? <SimulatedBadge compact /> : null}
                    </div>
                  </div>
                </div>
                {potential > 0 ? (
                  <p
                    className="mt-3 flex items-baseline gap-3 border-t border-border pl-1 pt-2.5 text-[14px] text-foreground"
                    data-testid="v1-ticket-potential"
                  >
                    <span className="text-[17px] font-bold text-primary">
                      +{money(potential, r.currency)}
                    </span>
                    {t("v1.tickets.potentialLabel")}
                  </p>
                ) : null}
                {r.status === "pending_analysis" ? (
                  <div className="space-y-2 pt-2">
                    <p className="text-xs text-muted-foreground">{t("v1.pendingOcr")}</p>
                    <AnalyzeButton receiptId={r.id} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function V1ReceiptDetail({
  receiptId,
  declareFor,
}: {
  receiptId: string;
  /** Opportunité dont le montant s'ouvre directement (réponse « Oui » au rappel). */
  declareFor?: string | undefined;
}) {
  const { user } = useAuth();
  const { t, money, day, dateTime, code, locale } = useLocale();
  const get = useServerFn(getMyReceiptV1);
  const del = useServerFn(deleteMyReceiptV1);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const mode = useAppMode();
  const {
    data: r,
    isPending,
    error,
  } = useQuery({
    queryKey: ["v1-receipt", receiptId],
    enabled: !!user,
    queryFn: () => get({ data: { receiptId } }),
  });
  const remove = useMutation({
    mutationFn: () => del({ data: { receiptId } }),
    onSuccess: () => {
      toast.success(t("v1.deleted"));
      void qc.invalidateQueries({ queryKey: ["v1-receipts"] });
      void navigate({ to: "/tickets" });
    },
    onError: () => toast.error(t("v1.deleteFailed")),
  });
  const back = (
    <Link
      to="/tickets"
      className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="h-4 w-4" />
      {t("v1.detail.back")}
    </Link>
  );
  if (isPending)
    return (
      <div className="space-y-3">
        {back}
        <Skeleton className="h-40 rounded-3xl" />
      </div>
    );
  if (error)
    return (
      <div className="space-y-3">
        {back}
        <p className="text-sm text-destructive">{t("common.error")}</p>
      </div>
    );
  if (!r)
    return (
      <div className="space-y-3">
        {back}
        <p className="text-sm text-muted-foreground">{t("v1.detail.notFound")}</p>
      </div>
    );
  const w = r.window;
  return (
    <div className="space-y-4" data-testid="v1-receipt-detail">
      {back}
      <section className="ds-ticket space-y-2 p-5" data-testid="v1-ticket-header">
        <h1 className="text-2xl">
          {canRetakePhoto(r.status, r.failureCode)
            ? t(receiptStatusKey(r.status, r.failureCode))
            : (r.merchant ?? t("tickets.unknownMerchant"))}
        </h1>
        <p className="text-sm text-muted-foreground">
          {r.purchaseDate
            ? t("tickets.purchasedOn", { date: day(r.purchaseDate) })
            : t("v1.reason.purchase_date_unknown")}
          {r.storeRef ? ` · ${t("v1.detail.store", { ref: r.storeRef })}` : ""}
          {r.totalCents != null
            ? ` · ${t("v1.detail.total", { amount: money(r.totalCents, r.currency) })}`
            : ""}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="v1-receipt-status"
            className={STATUS_TONE[receiptStatusTone(r.status, r.failureCode)]}
          >
            {t(receiptStatusKey(r.status, r.failureCode))}
          </span>
          {r.simulated ? <SimulatedBadge /> : null}
          {r.analysis ? (
            <span className="text-xs text-muted-foreground">
              {t("v1.detail.readBy", { date: dateTime(r.analysis.at) })}
            </span>
          ) : null}
        </div>
        {r.simulated ? (
          <p className="text-xs text-muted-foreground">
            {t(
              r.analysis?.model?.startsWith("replay:")
                ? "v1.simulatedReplayNote"
                : "v1.simulatedNote",
            )}
          </p>
        ) : null}
        {r.failureCode ? (
          <p className="text-sm text-foreground">{t(receiptFailureKey(r.status, r.failureCode))}</p>
        ) : null}
        {canRetakePhoto(r.status, r.failureCode) ? <RetakePhotoButton /> : null}
        {r.status === "pending_analysis" ? (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">{t("v1.pendingOcr")}</p>
            <AnalyzeButton receiptId={r.id} />
          </div>
        ) : null}
        <OriginalDocumentButton path={r.storagePath} mimeType={r.mimeType} />
      </section>

      {r.items.length ? (
        <section className="space-y-2 ds-card p-5">
          <h2 className="font-semibold">{t("v1.detail.itemsTitle")}</h2>
          <ul className="divide-y divide-border" data-testid="v1-items">
            {r.items.map((i) => (
              <li key={i.id} className="space-y-0.5 py-2">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate text-sm font-medium">{i.description}</span>
                  {i.totalCents != null ? (
                    <span className="text-sm tabular-nums">{money(i.totalCents, r.currency)}</span>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  {i.sku ? t("v1.item.sku", { sku: i.sku }) : null}
                  {i.quantity != null
                    ? `${i.sku ? " · " : ""}${t("v1.item.qty", { n: i.quantity })}`
                    : ""}
                  {i.unitCents != null
                    ? ` · ${t("v1.item.unit", { amount: money(i.unitCents, r.currency) })}`
                    : ""}
                </p>
                {/* Échéance : une seule fois, dans la section politique ; la ligne dit seulement son état. */}
                <p
                  data-testid="v1-item-watch"
                  className={
                    i.watch?.status === "active" ? "ds-chip ds-chip-watch" : "ds-chip ds-chip-muted"
                  }
                >
                  {i.watch
                    ? t(
                        i.watch.status === "active"
                          ? "v1.item.watchedShort"
                          : i.watch.status === "expired"
                            ? "v1.item.watchEnded"
                            : "v1.item.watchClosed",
                      )
                    : t(`v1.notWatched.${i.notWatched}` as MessageKey)}
                </p>
                <ItemPriceV1
                  item={i}
                  currency={r.currency}
                  receiptId={r.id}
                  autoOpen={!!declareFor && i.opportunity?.id === declareFor}
                />
              </li>
            ))}
          </ul>
          {r.items.some((i) => i.onlinePrice) ? null : (
            <p className="pt-1 text-xs text-muted-foreground">{t("v1.detail.noPrice")}</p>
          )}
        </section>
      ) : null}

      {r.merchant ? (
        <section className="space-y-2 ds-card p-5" data-testid="v1-policy">
          <h2 className="font-semibold">{t("v1.detail.policyTitle")}</h2>
          {r.policy && w.baseDays != null && w.baseDeadline ? (
            <>
              <p className="text-sm">
                {t("v1.detail.base", { days: w.baseDays, date: day(w.baseDeadline) })}
              </p>
              {w.memberDays != null && w.memberDeadline ? (
                <p className="text-sm">
                  {t("v1.detail.member", { days: w.memberDays, date: day(w.memberDeadline) })}
                </p>
              ) : null}
              <p className="text-sm font-semibold" data-testid="v1-watch-until">
                {w.deadline
                  ? t(
                      r.items.some((i) => i.watch) &&
                        !r.items.some((i) => i.watch?.status === "active")
                        ? "v1.detail.watchEnded"
                        : "v1.detail.watchUntil",
                      { date: day(w.deadline) },
                    )
                  : t("v1.detail.windowUnknown")}
              </p>
              {w.reasons.map((reason) => (
                <p key={reason} className="text-xs text-warning-foreground dark:text-warning">
                  {t(`v1.reason.${reason}` as MessageKey, { days: w.memberDays ?? "" })}
                  {reason === "member_status_unknown" ? (
                    <>
                      {" "}
                      <Link to="/profil" className="font-semibold underline">
                        {t("v1.detail.setMember")}
                      </Link>
                    </>
                  ) : null}
                </p>
              ))}
              {r.policy.conditions.length || r.policy.exclusions.length ? (
                <details data-testid="v1-conditions" className="pt-1">
                  <summary className="cursor-pointer text-sm font-semibold text-primary">
                    {t("v1.detail.showConditions")}
                  </summary>
                  <div className="mt-2 space-y-2">
                    {r.policy.conditions.length ? (
                      <div className="pt-1">
                        <p className="text-xs font-semibold">{t("v1.detail.conditions")}</p>
                        <ul className="list-disc pl-5 text-xs text-muted-foreground">
                          {r.policy.conditions.map((c) => (
                            <li key={c}>{policyText(locale, c)}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {r.policy.exclusions.length ? (
                      <div>
                        <p className="text-xs font-semibold">{t("v1.detail.exclusions")}</p>
                        <ul className="list-disc pl-5 text-xs text-muted-foreground">
                          {r.policy.exclusions.map((c) => (
                            <li key={c}>{policyText(locale, c)}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                </details>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t("v1.detail.policyUnknown")}</p>
          )}
        </section>
      ) : null}

      <Button
        variant="outline"
        className="w-full"
        disabled={remove.isPending}
        onClick={() => {
          if (window.confirm(t("v1.deleteConfirm"))) remove.mutate();
        }}
      >
        {t("v1.delete")}
      </Button>

      {mode.simulation ? (
        <SimulationTools
          receiptId={r.id}
          items={r.items
            .filter((i) => i.watch?.status === "active")
            .map((i) => ({ id: i.id, description: i.description }))}
        />
      ) : null}
    </div>
  );
}

/** « Reprendre la photo » : un clic ouvre l'appareil photo ; le nouveau scan crée un nouveau ticket. */
function RetakePhotoButton() {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" data-testid="v1-retake-photo" size="lg" onClick={() => setOpen(true)}>
        <Camera className="h-4 w-4" />
        {t("v1.retake.button")}
      </Button>
      <ScanSheet open={open} onOpenChange={setOpen} startWith="camera" />
    </>
  );
}
