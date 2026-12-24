// File « À corriger » (ADMIN) : liste des tickets en attente, puis un ticket avec sa photo à côté des champs lus.
// Chaque appel est refusé par le serveur sans le drapeau admin ; un refus affiche « Accès réservé ».
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeft, Inbox, ShieldAlert } from "lucide-react";
import { EmptyState } from "@/components/dealscan/app-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { useLocale } from "@/hooks/use-locale";
import type { MessageKey } from "@/lib/i18n";
import { getCorrectionTicketV1, listCorrectionQueueV1 } from "@/lib/v1/admin-v1.functions";
import { AdminChecksV1 } from "./checks-v1";

const forbidden = (e: unknown) => e instanceof Error && e.message.includes("admin_only");

function Forbidden() {
  const { t } = useLocale();
  return (
    <div data-testid="v1-admin-forbidden">
      <EmptyState
        icon={ShieldAlert}
        title={t("v1.admin.forbiddenTitle")}
        text={t("v1.admin.forbiddenText")}
      />
    </div>
  );
}

export function AdminCorrectionsV1({ receiptId }: { receiptId: string | null }) {
  return receiptId ? <AdminTicket receiptId={receiptId} /> : <AdminQueue />;
}

function AdminQueue() {
  const { t, dateTime } = useLocale();
  const list = useServerFn(listCorrectionQueueV1);
  const q = useQuery({ queryKey: ["v1-admin-queue"], queryFn: () => list(), retry: false });
  if (q.isPending)
    return (
      <div className="space-y-3">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-20 rounded-3xl" />
        ))}
      </div>
    );
  if (q.error)
    return forbidden(q.error) ? (
      <Forbidden />
    ) : (
      <p className="text-sm text-destructive">{t("common.error")}</p>
    );
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("v1.admin.intro")}</p>
      {!q.data.items.length ? (
        <EmptyState icon={Inbox} title={t("v1.admin.emptyTitle")} text={t("v1.admin.emptyText")} />
      ) : (
        <ul className="space-y-3" data-testid="v1-admin-queue">
          {q.data.items.map((e) => (
            <li key={e.receiptId}>
              <Link
                to="/admin/corrections"
                search={{ receipt: e.receiptId }}
                className="block space-y-1 rounded-3xl border border-warning/40 bg-card p-4"
                data-testid="v1-admin-queue-item"
              >
                <p className="font-semibold">{e.merchantRead ?? t("v1.admin.merchantNone")}</p>
                <p className="text-xs text-muted-foreground">
                  {t("v1.admin.receivedAt", { date: dateTime(e.receivedAt) })}
                </p>
                <p className="text-sm">
                  {e.fields.map((f) => t(`v1.admin.field.${f}` as MessageKey)).join(" · ")}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AdminTicket({ receiptId }: { receiptId: string }) {
  const { t, money, day, dateTime } = useLocale();
  const get = useServerFn(getCorrectionTicketV1);
  // Pas de cache : chaque ouverture est journalisée et le lien de la photo est de courte durée.
  const q = useQuery({
    queryKey: ["v1-admin-ticket", receiptId],
    queryFn: () => get({ data: { receiptId } }),
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const back = (
    <Link
      to="/admin/corrections"
      className="inline-flex items-center gap-1 text-sm text-muted-foreground"
    >
      <ArrowLeft className="h-4 w-4" />
      {t("v1.admin.back")}
    </Link>
  );
  if (q.isPending) return <Skeleton className="h-64 rounded-3xl" />;
  if (q.error)
    return forbidden(q.error) ? (
      <Forbidden />
    ) : (
      <p className="text-sm text-destructive">{t("common.error")}</p>
    );
  const r = q.data;
  if (!r)
    return (
      <div className="space-y-3">
        {back}
        <p className="text-sm text-muted-foreground">{t("v1.admin.notFound")}</p>
      </div>
    );
  const na = t("v1.admin.none");
  return (
    <div className="space-y-4" data-testid="v1-admin-ticket">
      {back}
      <div className="grid gap-4 md:grid-cols-2">
        <section
          className="rounded-3xl border border-border bg-card p-3"
          data-testid="v1-admin-photo"
        >
          {r.photo && r.photo.mimeType.startsWith("image/") ? (
            <img
              src={r.photo.url}
              alt={t("v1.admin.photoAlt")}
              className="max-h-[70vh] w-full rounded-2xl object-contain"
            />
          ) : r.photo ? (
            <a
              href={r.photo.url}
              target="_blank"
              rel="noreferrer"
              className="text-sm font-semibold text-primary underline"
            >
              {t("v1.admin.openPdf")}
            </a>
          ) : (
            <p className="p-4 text-sm text-muted-foreground">{t("v1.admin.photoMissing")}</p>
          )}
        </section>
        <div className="space-y-4">
          <section
            className="space-y-1 rounded-3xl border border-border bg-card p-4 text-sm"
            data-testid="v1-admin-fields"
          >
            <h2 className="font-semibold">{t("v1.admin.readTitle")}</h2>
            <p>{t("v1.admin.readMerchant", { value: r.merchantName ?? r.merchantRead ?? na })}</p>
            <p>{t("v1.admin.readDate", { value: r.purchaseDate ? day(r.purchaseDate) : na })}</p>
            <p>{t("v1.admin.readStore", { value: r.storeRef ?? na })}</p>
            <p>
              {t("v1.admin.readTotal", {
                value: r.totalCents != null ? money(r.totalCents, "CAD") : na,
              })}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("v1.admin.receivedAt", { date: dateTime(r.receivedAt) })}
            </p>
            <ul className="mt-2 divide-y divide-border">
              {r.items.map((i) => (
                <li key={i.line} className="py-1.5 text-xs">
                  <span className="font-medium">
                    {i.line}. {i.description}
                  </span>
                  <span className="block text-muted-foreground">
                    {t("v1.admin.itemLine", {
                      sku: i.sku ?? na,
                      qty: i.quantity ?? na,
                      price: i.unitCents != null ? money(i.unitCents, "CAD") : na,
                    })}
                  </span>
                </li>
              ))}
            </ul>
          </section>
          <AdminChecksV1
            receiptId={r.id}
            checks={r.checks}
            currency="CAD"
            merchantChoices={r.merchantChoices}
            items={r.items.map((i) => ({ line: i.line, description: i.description }))}
          />
        </div>
      </div>
    </div>
  );
}
