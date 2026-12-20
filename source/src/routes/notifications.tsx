import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Bell, TrendingDown } from "lucide-react";
import { AppShell, EmptyState } from "@/components/dealscan/app-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { getMyNotifications, markNotificationRead } from "@/lib/opportunities.functions";
import { V1NotificationList } from "@/components/v1/notifications-v1";
import { useAppMode } from "@/hooks/use-app-mode";
import { useLocale } from "@/hooks/use-locale";
import { pageTitle, translate } from "@/lib/i18n";

export const Route = createFileRoute("/notifications")({
  head: ({ match: { context: { locale } } }) => ({
    meta: [
      { title: pageTitle(locale, "nav.notifications") },
      { name: "description", content: translate(locale, "notif.metaDescription") },
      { property: "og:title", content: pageTitle(locale, "nav.notifications") },
      { property: "og:description", content: translate(locale, "notif.metaDescription") },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: NotificationsPage,
});

function NotificationsPage() {
  const { t } = useLocale();
  const mode = useAppMode();
  return (
    <AppShell title={t("nav.notifications")}>
      {!mode.ready ? null : mode.dataModel === "v1" ? <V1NotificationList /> : <NotificationList />}
    </AppShell>
  );
}

function NotificationList() {
  const { t, locale, dateTime } = useLocale();
  const fetchNotifications = useServerFn(getMyNotifications);
  const markRead = useServerFn(markNotificationRead);
  const qc = useQueryClient();
  const { data, isPending, error } = useQuery({ queryKey: ["notifications"], queryFn: () => fetchNotifications() });
  const read = useMutation({
    mutationFn: (id: string) => markRead({ data: { id } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["notifications"] }),
  });
  if (isPending) return <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-24 rounded-3xl" />)}</div>;
  if (error) return <p className="text-sm text-destructive">{t("notif.loadFailed")}</p>;
  if (data.items.length === 0) return <EmptyState icon={Bell} title={t("notif.emptyTitle")} text={t("notif.emptyText")} />;
  return (
    <ul className="space-y-3">
      {data.items.map((n) => {
        // Stored texts are French; a known kind is shown in the reader's language.
        const english = locale === "en" && n.kind === "refund_opportunity";
        const title = english ? t("opportunity.title") : n.title;
        const text = english ? t("notif.refundBody") : n.body;
        const body = (
          <>
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-warning/15 text-warning-foreground dark:text-warning"><TrendingDown className="h-5 w-5" /></span>
            <div className="min-w-0">
              <p className="font-semibold">{title}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">{text}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {dateTime(n.createdAt)}{n.read ? "" : ` · ${t("notif.new")}`}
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
