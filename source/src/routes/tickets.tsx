import { DeleteReceiptButton } from "@/components/dealscan/delete-receipt-button";
import { createFileRoute, Link } from "@tanstack/react-router";
import { V1TicketList } from "@/components/v1/receipts-v1";
import { useAppMode } from "@/hooks/use-app-mode";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { getMyWatchSummaries, retryReceiptAnalysis } from "@/lib/receipts.functions";
import { getMyOpportunities } from "@/lib/opportunities.functions";
import { FileText, Receipt } from "lucide-react";
import { AppShell, EmptyState } from "@/components/dealscan/app-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useLocale } from "@/hooks/use-locale";
import { pageTitle, translate } from "@/lib/i18n";

export const Route = createFileRoute("/tickets")({
  head: ({
    match: {
      context: { locale },
    },
  }) => ({
    meta: [
      { title: pageTitle(locale, "tickets.metaTitle") },
      { name: "description", content: translate(locale, "tickets.metaDescription") },
      { property: "og:title", content: pageTitle(locale, "tickets.metaTitle") },
      { property: "og:description", content: translate(locale, "tickets.metaDescription") },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: TicketsPage,
});

function TicketsPage() {
  const { t } = useLocale();
  const mode = useAppMode();
  return (
    <AppShell title={t("nav.tickets")} accent={t("design.accent.tickets")}>
      {!mode.ready ? null : mode.dataModel === "v1" ? <V1TicketList /> : <TicketList />}
    </AppShell>
  );
}

function TicketList() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { t, tn, money, date, day, code } = useLocale();
  const retry = useServerFn(retryReceiptAnalysis);
  const retryMutation = useMutation({
    mutationFn: (receiptId: string) => retry({ data: { receiptId } }),
    onSuccess: (result) => {
      toast.success(
        result.status === "already_running" ? t("tickets.retryRunning") : t("tickets.retried"),
      );
      void queryClient.invalidateQueries({ queryKey: ["receipts", user?.id] });
    },
    onError: () => toast.error(t("tickets.retryFailed")),
  });
  const fetchFiches = useServerFn(getMyOpportunities);
  const fiches = useQuery({
    queryKey: ["opportunities"],
    enabled: !!user,
    queryFn: () => fetchFiches(),
  });
  const fetchWatches = useServerFn(getMyWatchSummaries);
  const watches = useQuery({
    queryKey: ["watch-summaries", user?.id],
    enabled: !!user,
    queryFn: () => fetchWatches(),
  });
  const { data, isPending, error } = useQuery({
    queryKey: ["receipts", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const [receiptsResult, analysesResult] = await Promise.all([
        supabase
          .from("receipts")
          .select(
            "id, status, created_at, purchase_date, total_amount, currency, source, merchants(name), receipt_items(count)",
          )
          .order("created_at", { ascending: false }),
        supabase
          .from("receipt_analyses")
          .select("receipt_id, checkpoint, last_error, reconciliation")
          .eq("is_current", true),
      ]);
      if (receiptsResult.error) throw receiptsResult.error;
      if (analysesResult.error) throw analysesResult.error;
      return {
        receipts: receiptsResult.data ?? [],
        analyses: new Map(
          (analysesResult.data ?? []).map((analysis) => [analysis.receipt_id, analysis]),
        ),
      };
    },
    refetchInterval: (query) => {
      const receipts = query.state.data?.receipts ?? [];
      return receipts.some((receipt) => ["pending_analysis", "analyzing"].includes(receipt.status))
        ? 3000
        : false;
    },
  });

  if (isPending)
    return (
      <div className="space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-24 rounded-3xl" />
        ))}
      </div>
    );
  if (error) return <p className="text-sm text-destructive">{t("tickets.loadFailed")}</p>;
  if (data.receipts.length === 0)
    return (
      <EmptyState icon={Receipt} title={t("tickets.emptyTitle")} text={t("tickets.emptyText")} />
    );

  return (
    <ul className="space-y-3">
      {data.receipts.map((r) => {
        const analysis = data.analyses.get(r.id);
        const lineCount = r.receipt_items[0]?.count ?? 0;
        const drops = (fiches.data ?? []).filter((f) => f.receiptId === r.id);
        const w = (watches.data ?? []).find((s) => s.receiptId === r.id);
        const watchParts =
          w && w.products > 0
            ? [
                tn("tickets.w.products", w.products),
                tn("tickets.w.identified", w.identified),
                tn("tickets.w.watched", w.watched),
                w.identifying > 0 ? t("tickets.w.identifying", { n: w.identifying }) : null,
                w.suspended > 0 ? tn("tickets.w.suspended", w.suspended) : null,
                w.failed > 0 ? tn("tickets.w.failed", w.failed) : null,
                w.unavailable > 0 ? t("tickets.w.unavailable", { n: w.unavailable }) : null,
                w.expired > 0 ? tn("tickets.w.expired", w.expired) : null,
                tn("tickets.w.drops", drops.length),
              ]
                .filter(Boolean)
                .join(" · ")
            : null;
        const reconciliation =
          analysis?.reconciliation &&
          typeof analysis.reconciliation === "object" &&
          !Array.isArray(analysis.reconciliation)
            ? (analysis.reconciliation as Record<string, unknown>)
            : null;
        const difference =
          typeof reconciliation?.["differenceCents"] === "number"
            ? reconciliation["differenceCents"]
            : null;
        return (
          <li
            key={r.id}
            className="relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 ds-card p-4"
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-secondary text-secondary-foreground">
              <FileText className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <Link
                to="/tickets/$receiptId"
                params={{ receiptId: r.id }}
                className="block truncate font-semibold after:absolute after:inset-0"
              >
                {r.merchants?.name ?? t("tickets.unknownMerchant")}
              </Link>
              <p className="text-sm text-muted-foreground">
                {r.purchase_date
                  ? `${t("tickets.purchasedOn", { date: day(r.purchase_date) })} · `
                  : ""}
                {t("tickets.importedOn", {
                  date: date(r.created_at, { day: "numeric", month: "long" }),
                })}
                {r.total_amount != null
                  ? ` · ${money(Math.round(Number(r.total_amount) * 100), r.currency)}`
                  : ""}
              </p>
              {analysis ? (
                <p className="text-xs text-muted-foreground">
                  {code("checkpoint", analysis.checkpoint)}
                  {lineCount > 0 ? ` · ${tn("tickets.lines", lineCount)}` : ""}
                  {difference != null && difference !== 0
                    ? ` · ${t("tickets.difference", { amount: money(Math.abs(difference), r.currency) })}`
                    : ""}
                </p>
              ) : null}
              {watchParts ? (
                <p className="text-xs text-foreground">
                  {watchParts}
                  {w && w.fees > 0 ? (
                    <span className="text-muted-foreground"> · {tn("tickets.fees", w.fees)}</span>
                  ) : null}
                </p>
              ) : null}
              {analysis?.last_error ? (
                <div className="mt-1 space-y-2">
                  <p className="text-xs text-destructive">{t("tickets.readFailed")}</p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="relative z-10"
                    disabled={retryMutation.isPending}
                    onClick={() => retryMutation.mutate(r.id)}
                  >
                    {t("tickets.retry")}
                  </Button>
                </div>
              ) : null}
            </div>
            {drops.length > 0 ? (
              <div className="relative z-10 col-span-3 space-y-1 rounded-2xl bg-warning/15 px-3 py-2 text-sm text-warning-foreground dark:text-warning">
                <p className="font-semibold">
                  {tn("tickets.dropsDetected", drops.length, {
                    amount: money(
                      Math.round(drops.reduce((sum, f) => sum + f.amount, 0) * 100),
                      r.currency,
                    ),
                  })}
                </p>
                <ul className="space-y-0.5">
                  {drops.map((f) => (
                    <li key={f.id}>
                      <Link
                        to="/remboursements/$opportunityId"
                        params={{ opportunityId: f.id }}
                        className="block truncate underline"
                      >
                        {t("tickets.seeCard", { title: f.title })}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="col-span-3 flex flex-wrap items-center justify-between gap-2">
              <span className="rounded-full bg-warning/15 px-2.5 py-1 text-xs font-semibold text-warning-foreground dark:text-warning">
                {code("receiptStatus", r.status)}
              </span>
              <DeleteReceiptButton receiptId={r.id} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
