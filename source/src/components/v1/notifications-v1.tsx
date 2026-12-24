// Notifications V1 : codes et paramètres traduits ici (FR/EN). Une baisse reste « à confirmer en magasin ».
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Bell, HelpCircle, Tag, TrendingDown } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/dealscan/app-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useLocale } from "@/hooks/use-locale";
import { notificationKeys } from "@/lib/v1/notifications-v1";
import { listMyNotificationsV1, markNotificationReadV1 } from "@/lib/v1/prices-v1.functions";
import { answerReminderV1 } from "@/lib/v1/wallet-v1.functions";
import { useBrandDisplay } from "./protect-v1";

export function V1NotificationList() {
  const { user } = useAuth();
  const { t, money, dateTime } = useLocale();
  const list = useServerFn(listMyNotificationsV1);
  const markRead = useServerFn(markNotificationReadV1);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data, isPending, error } = useQuery({
    queryKey: ["v1-notifications", user?.id],
    enabled: !!user,
    queryFn: () => list(),
  });
  const answerFn = useServerFn(answerReminderV1);
  const answer = useMutation({
    mutationFn: (v: { notificationId: string; answer: "yes" | "refused" | "not_yet" }) =>
      answerFn({ data: v }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["v1-notifications"] });
      void qc.invalidateQueries({ queryKey: ["v1-receipt"] });
      void qc.invalidateQueries({ queryKey: ["v1-wallet"] });
      void qc.invalidateQueries({ queryKey: ["v1-home"] });
    },
    onError: () => toast.error(t("common.error")),
  });
  const read = useMutation({
    mutationFn: (id: string) => markRead({ data: { id } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["v1-notifications"] }),
  });
  // Marque de démonstration : nom local éventuel (public/brands-local), à l'affichage seulement.
  const demo = useBrandDisplay(data?.items.find((n) => n.brand?.isDemo)?.brand ?? null);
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
        const reminder = n.kind === "refund_reminder";
        const protect = n.kind === "price_protect";
        const brand = n.brand ? (n.brand.isDemo ? demo.name : n.brand.name) : "";
        const body = (
          <>
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-warning/15 text-warning-foreground dark:text-warning">
              {reminder ? (
                <HelpCircle className="h-5 w-5" />
              ) : protect ? (
                <Tag className="h-5 w-5" />
              ) : (
                <TrendingDown className="h-5 w-5" />
              )}
            </span>
            <div className="min-w-0">
              <p className="font-semibold">
                {t(keys.title, {
                  brand,
                  amount: n.potentialCents != null ? money(n.potentialCents, "CAD") : "",
                })}
              </p>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {t(keys.body, {
                  brand,
                  item: n.item ?? "",
                  count: n.watched ?? 0,
                  amount: n.potentialCents != null ? money(n.potentialCents, "CAD") : "",
                })}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {dateTime(n.createdAt)}
                {n.read ? "" : ` · ${t("notif.new")}`}
              </p>
              {reminder && !n.read && n.receiptId && n.opportunityId ? (
                <div className="mt-3 flex flex-wrap gap-2" data-testid="v1-reminder-answer">
                  <Button
                    type="button"
                    size="sm"
                    disabled={answer.isPending}
                    onClick={() =>
                      answer.mutate(
                        { notificationId: n.id, answer: "yes" },
                        {
                          // « Oui, remboursé » : le montant s'ouvre, prérempli ; la déclaration reste faite par le client.
                          onSuccess: () =>
                            void navigate({
                              to: "/tickets/$receiptId",
                              params: { receiptId: n.receiptId! },
                              search: { declare: n.opportunityId! },
                            }),
                        },
                      )
                    }
                  >
                    {t("v1.notif.answerYes")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={answer.isPending}
                    onClick={() =>
                      answer.mutate(
                        { notificationId: n.id, answer: "refused" },
                        { onSuccess: () => toast.info(t("v1.notif.refusedNoted")) },
                      )
                    }
                  >
                    {t("v1.notif.answerRefused")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={answer.isPending}
                    onClick={() =>
                      answer.mutate(
                        { notificationId: n.id, answer: "not_yet" },
                        { onSuccess: () => toast.info(t("v1.notif.notYetNoted")) },
                      )
                    }
                  >
                    {t("v1.notif.answerNotYet")}
                  </Button>
                </div>
              ) : null}
            </div>
          </>
        );
        const cls = `grid grid-cols-[auto_minmax(0,1fr)] gap-4 rounded-3xl border bg-card p-4 ${n.read ? "border-border" : "border-primary/40"}`;
        return (
          <li key={n.id}>
            {protect && n.protectEventId ? (
              <Link
                to="/protection/$eventId"
                params={{ eventId: n.protectEventId }}
                className={cls}
                data-testid="v1-notif-protect"
                onClick={() => {
                  if (!n.read) read.mutate(n.id);
                }}
              >
                {body}
              </Link>
            ) : n.kind === "admin_review" ? (
              <Link
                to="/admin/corrections"
                search={n.receiptId ? { receipt: n.receiptId } : {}}
                className={cls}
                data-testid="v1-notif-admin-review"
                onClick={() => {
                  if (!n.read) read.mutate(n.id);
                }}
              >
                {body}
              </Link>
            ) : n.receiptId && !reminder ? (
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
