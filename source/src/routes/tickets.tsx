import { DeleteReceiptButton } from "@/components/dealscan/delete-receipt-button";
import { createFileRoute, Link } from "@tanstack/react-router";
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
import { RECEIPT_STATUS_LABELS } from "@/lib/receipt-file";
import { formatMoney } from "@/lib/wallet";

export const Route = createFileRoute("/tickets")({
  head: () => ({
    meta: [
      { title: "Mes tickets — DealScan" },
      { name: "description", content: "Vos tickets scannés et leur surveillance de prix." },
      { property: "og:title", content: "Mes tickets — DealScan" },
      { property: "og:description", content: "Vos tickets scannés et leur surveillance de prix." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: TicketsPage,
});

function TicketsPage() {
  return (
    <AppShell title="Mes tickets">
      <TicketList />
    </AppShell>
  );
}

const CHECKPOINT_LABELS: Record<string, string> = {
  received: "Ticket reçu",
  knowledge_checked: "Connaissances internes consultées",
  ocr_completed: "Texte lu",
  extraction_validated: "Lignes validées",
  normalized: "Lignes normalisées",
  duplicate_checked: "Doublons vérifiés",
  completed: "Lecture terminée",
  failed: "Analyse interrompue",
};

function TicketList() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const retry = useServerFn(retryReceiptAnalysis);
  const retryMutation = useMutation({
    mutationFn: (receiptId: string) => retry({ data: { receiptId } }),
    onSuccess: (result) => {
      toast.success(result.status === "already_running" ? "L'analyse est déjà en cours." : "Analyse relancée.");
      void queryClient.invalidateQueries({ queryKey: ["receipts", user?.id] });
    },
    onError: () => toast.error("Impossible de relancer l'analyse. Réessayez dans un instant."),
  });
  const fetchFiches = useServerFn(getMyOpportunities);
  const fiches = useQuery({ queryKey: ["opportunities"], enabled: !!user, queryFn: () => fetchFiches() });
  const fetchWatches = useServerFn(getMyWatchSummaries);
  const watches = useQuery({ queryKey: ["watch-summaries", user?.id], enabled: !!user, queryFn: () => fetchWatches() });
  const { data, isPending, error } = useQuery({
    queryKey: ["receipts", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const [receiptsResult, analysesResult] = await Promise.all([
        supabase
          .from("receipts")
          .select("id, status, created_at, purchase_date, total_amount, currency, source, merchants(name), receipt_items(count)")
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
        analyses: new Map((analysesResult.data ?? []).map((analysis) => [analysis.receipt_id, analysis])),
      };
    },
    refetchInterval: (query) => {
      const receipts = query.state.data?.receipts ?? [];
      return receipts.some((receipt) => ["pending_analysis", "analyzing"].includes(receipt.status)) ? 3000 : false;
    },
  });

  if (isPending) return <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-3xl" />)}</div>;
  if (error) return <p className="text-sm text-destructive">Impossible de charger vos tickets. Réessayez dans un instant.</p>;
  if (data.receipts.length === 0) return <EmptyState icon={Receipt} title="Aucun ticket pour l'instant" text="Scannez votre premier ticket depuis l'onglet Scanner pour lancer la surveillance." />;

  return (
    <ul className="space-y-3">
      {data.receipts.map((r) => {
        const analysis = data.analyses.get(r.id);
        const lineCount = r.receipt_items[0]?.count ?? 0;
        const drops = (fiches.data ?? []).filter((f) => f.receiptId === r.id);
        const w = (watches.data ?? []).find((s) => s.receiptId === r.id);
        const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
        const watchParts = w && w.products > 0 ? [
          plural(w.products, "produit", "produits"), plural(w.identified, "identifié", "identifiés"), plural(w.watched, "surveillé", "surveillés"),
          w.identifying > 0 ? `${w.identifying} en identification` : null, w.suspended > 0 ? plural(w.suspended, "suspendue", "suspendues") : null,
          w.failed > 0 ? plural(w.failed, "actualisation échouée", "actualisations échouées") : null, w.unavailable > 0 ? `${w.unavailable} sans source` : null,
          w.expired > 0 ? plural(w.expired, "expirée", "expirées") : null, `${drops.length} baisse${drops.length > 1 ? "s" : ""}`,
        ].filter(Boolean).join(" · ") : null;
        const reconciliation = analysis?.reconciliation && typeof analysis.reconciliation === "object" && !Array.isArray(analysis.reconciliation)
          ? analysis.reconciliation as Record<string, unknown>
          : null;
        const difference = typeof reconciliation?.["differenceCents"] === "number" ? reconciliation["differenceCents"] : null;
        return (
          <li key={r.id} className="relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 rounded-3xl border border-border bg-card p-4">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-secondary text-secondary-foreground"><FileText className="h-5 w-5" /></span>
            <div className="min-w-0">
              <Link to="/tickets/$receiptId" params={{ receiptId: r.id }} className="block truncate font-semibold after:absolute after:inset-0">{r.merchants?.name ?? "Enseigne à identifier"}</Link>
              <p className="text-sm text-muted-foreground">
                {r.purchase_date ? `Achat le ${new Date(`${r.purchase_date}T12:00:00`).toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" })} · ` : ""}Importé le {new Date(r.created_at).toLocaleDateString("fr-CA", { day: "numeric", month: "long" })}
                {r.total_amount != null ? ` · ${formatMoney(Math.round(Number(r.total_amount) * 100), r.currency)}` : ""}
              </p>
              {analysis ? (
                <p className="text-xs text-muted-foreground">
                  {CHECKPOINT_LABELS[analysis.checkpoint] ?? analysis.checkpoint}
                  {lineCount > 0 ? ` · ${lineCount} ligne${lineCount > 1 ? "s" : ""} comptabilisée${lineCount > 1 ? "s" : ""}` : ""}
                  {difference != null && difference !== 0 ? ` · écart de ${formatMoney(Math.abs(difference), r.currency)}` : ""}
                </p>
              ) : null}
              {watchParts ? (
                <p className="text-xs text-foreground">
                  {watchParts}
                  {w && w.fees > 0 ? <span className="text-muted-foreground"> · {w.fees} frais de caisse non surveillé{w.fees > 1 ? "s" : ""}</span> : null}
                </p>
              ) : null}
              {analysis?.last_error ? (
                <div className="mt-1 space-y-2">
                  <p className="text-xs text-destructive">La lecture de ce ticket n'a pas abouti. Vous pouvez relancer l'analyse.</p>
                  <Button size="sm" variant="outline" className="relative z-10" disabled={retryMutation.isPending} onClick={() => retryMutation.mutate(r.id)}>
                      Relancer l'analyse
                    </Button>
                </div>
              ) : null}
            </div>
            {drops.length > 0 ? (
              <div className="relative z-10 col-span-3 space-y-1 rounded-2xl bg-warning/15 px-3 py-2 text-sm text-warning-foreground dark:text-warning">
                <p className="font-semibold">
                  {drops.length} baisse{drops.length > 1 ? "s" : ""} détectée{drops.length > 1 ? "s" : ""} · {formatMoney(Math.round(drops.reduce((sum, f) => sum + f.amount, 0) * 100), r.currency)} potentiel{drops.length > 1 ? "s" : ""} — à confirmer en magasin
                </p>
                <ul className="space-y-0.5">
                  {drops.map((f) => (
                    <li key={f.id}>
                      <Link to="/remboursements/$opportunityId" params={{ opportunityId: f.id }} className="block truncate underline">Voir la fiche : {f.title}</Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="col-span-3 flex flex-wrap items-center justify-between gap-2">
            <span className="rounded-full bg-warning/15 px-2.5 py-1 text-xs font-semibold text-warning-foreground dark:text-warning">
              {RECEIPT_STATUS_LABELS[r.status] ?? r.status}
            </span>
            <DeleteReceiptButton receiptId={r.id} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
