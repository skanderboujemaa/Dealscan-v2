// Notifications V1 : codes et paramètres traduits ici (FR/EN). Une baisse reste « à confirmer en magasin ».
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Bell, TrendingDown } from "lucide-react";
import { EmptyState } from "@/components/dealscan/app-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useLocale } from "@/hooks/use-locale";
import { notificationKeys } from "@/lib/v1/notifications-v1";
import { listMyNotificationsV1, markNotificationReadV1 } from "@/lib/v1/prices-v1.functions";

export function V1NotificationList() {
  const { user } = useAuth();
  const { t, money, dateTime } = useLocale();
  const list = useServerFn(listMyNotificationsV1);
  const markRead = useServerFn(markNotificationReadV1);
  const qc = useQueryClient();
  const { data, isPending, error } = useQuery({
    queryKey: ["v1-notifications", user?.id],
    enabled: !!user,
    queryFn: () => list(),
  });
  const read = useMutation({
    mutationFn: (id: string) => markRead({ data: { id } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["v1-notifications"] }),
  });
  if (isPending)
    return (
      <div className="space-y-3">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-24 rounded-3xl" />
        ))}
      </div>
    );
  if (error) return <p className="text-sm text-destructive">{t("notif.loadFailed")}</p>;
  if (!data.items.length)
    return <EmptyState icon={Bell} title={t("notif.emptyTitle")} text={t("notif.emptyText")} />;
  return (
    <ul className="space-y-3" data-testid="v1-notifications">
      {data.items.map((n) => {
        const keys = notificationKeys(n);
        const body = (
          <>
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-warning/15 text-warning-foreground dark:text-warning">
              <TrendingDown className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <p className="font-semibold">{t(keys.title)}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {t(keys.body, {
                  item: n.item ?? "",
                  amount: n.potentialCents != null ? money(n.potentialCents, "CAD") : "",
                })}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {dateTime(n.createdAt)}
                {n.read ? "" : ` · ${t("notif.new")}`}
              </p>
            </div>
          </>
        );
        const cls = `grid grid-cols-[auto_minmax(0,1fr)] gap-4 rounded-3xl border bg-card p-4 ${n.read ? "border-border" : "border-primary/40"}`;
        return (
          <li key={n.id}>
            {n.receiptId ? (
              <Link
                to="/tickets/$receiptId"
                params={{ receiptId: n.receiptId }}
                className={cls}
                aria-label={`${t(keys.title)} — ${t("v1.notif.open")}`}
                onClick={() => {
                  if (!n.read) read.mutate(n.id);
                }}
              >
                {body}
              </Link>
            ) : (
              <div className={cls}>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
