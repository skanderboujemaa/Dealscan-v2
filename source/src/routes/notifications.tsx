import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Bell, TrendingDown } from "lucide-react";
import { AppShell, EmptyState } from "@/components/dealscan/app-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { getMyNotifications, markNotificationRead } from "@/lib/opportunities.functions";

export const Route = createFileRoute("/notifications")({
  head: () => ({
    meta: [
      { title: "Notifications — DealScan" },
      { name: "description", content: "Vos alertes de baisses de prix et de remboursements." },
      { property: "og:title", content: "Notifications — DealScan" },
      { property: "og:description", content: "Vos alertes DealScan." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: () => (
    <AppShell title="Notifications">
      <NotificationList />
    </AppShell>
  ),
});

function NotificationList() {
  const fetchNotifications = useServerFn(getMyNotifications);
  const markRead = useServerFn(markNotificationRead);
  const qc = useQueryClient();
  const { data, isPending, error } = useQuery({ queryKey: ["notifications"], queryFn: () => fetchNotifications() });
  const read = useMutation({
    mutationFn: (id: string) => markRead({ data: { id } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["notifications"] }),
  });
  if (isPending) return <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-24 rounded-3xl" />)}</div>;
  if (error) return <p className="text-sm text-destructive">Impossible de charger vos notifications. Réessayez dans un instant.</p>;
  if (data.items.length === 0) return <EmptyState icon={Bell} title="Aucune notification" text="Vous serez averti ici dès qu'une baisse de prix est détectée sur l'un de vos achats." />;
  return (
    <ul className="space-y-3">
      {data.items.map((n) => {
        const body = (
          <>
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-warning/15 text-warning-foreground dark:text-warning"><TrendingDown className="h-5 w-5" /></span>
            <div className="min-w-0">
              <p className="font-semibold">{n.title}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">{n.body}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {new Date(n.createdAt).toLocaleString("fr-CA", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}{n.read ? "" : " · Nouvelle"}
              </p>
            </div>
          </>
        );
        const cls = `grid grid-cols-[auto_minmax(0,1fr)] gap-4 rounded-3xl border bg-card p-4 ${n.read ? "border-border" : "border-primary/40"}`;
        return (
          <li key={n.id}>
            {n.opportunityId ? (
              <Link to="/remboursements/$opportunityId" params={{ opportunityId: n.opportunityId }} className={cls} onClick={() => { if (!n.read) read.mutate(n.id); }}>{body}</Link>
            ) : <div className={cls}>{body}</div>}
          </li>
        );
      })}
    </ul>
  );
}
