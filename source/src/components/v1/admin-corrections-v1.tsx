// File « À corriger » (ADMIN) : liste des tickets en attente, puis un ticket avec sa photo à côté des champs lus.
// Chaque appel est refusé par le serveur sans le drapeau admin ; un refus affiche « Accès réservé ».
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeft, Inbox, ShieldAlert } from "lucide-react";
import { EmptyState } from "@/components/dealscan/app-shell";
import { Button } from "@/components/ui/button";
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

// Phase 9 : même palette, sobre et dense, sans mascotte ni confettis. Sur ordinateur : file à gauche,
// photo au centre, champs et correction à droite.
export function AdminCorrectionsV1({ receiptId }: { receiptId: string | null }) {
  return receiptId ? <AdminTicket receiptId={receiptId} /> : <AdminQueue />;
}

/** File compacte (colonne de gauche) : le ticket ouvert est mis en évidence. */
function QueueColumn({ current }: { current: string }) {
  const { t, dateTime } = useLocale();
  const list = useServerFn(listCorrectionQueueV1);
  const q = useQuery({ queryKey: ["v1-admin-queue"], queryFn: () => list(), retry: false });
  const items = q.data?.items ?? [];
  return (
    <nav
      aria-label={t("v1.admin.title")}
      className="hidden lg:block"
      data-testid="v1-admin-queue-column"
    >
      <ul className="space-y-2">
        {items.map((e) => (
          <li key={e.receiptId}>
            <Link
              to="/admin/corrections"
              search={{ receipt: e.receiptId }}
              aria-current={e.receiptId === current ? "page" : undefined}
              className={`block rounded-2xl border-2 px-3 py-2 text-sm ${e.receiptId === current ? "border-primary bg-accent" : "border-border bg-card hover:border-primary"}`}
            >
              <span className="block truncate font-semibold">
                {e.merchantRead ?? t("v1.admin.merchantNone")}
              </span>
              <span className="block text-xs text-muted-foreground">{dateTime(e.receivedAt)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** « Passer » : ouvre le ticket suivant de la file, sans rien enregistrer (retour à la file s'il n'y en a pas). */
function SkipButton({ current }: { current: string }) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const list = useServerFn(listCorrectionQueueV1);
  const q = useQuery({ queryKey: ["v1-admin-queue"], queryFn: () => list(), retry: false });
  const items = q.data?.items ?? [];
  const i = items.findIndex((e) => e.receiptId === current);
  const next = items[i + 1] ?? items.find((e) => e.receiptId !== current);
  return (
    <Button
      type="button"
      variant="outline"
      data-testid="v1-admin-skip"
      onClick={() =>
        void navigate({ to: "/admin/corrections", search: next ? { receipt: next.receiptId } : {} })
      }
    >
      {t("v1.admin.skip")}
    </Button>
  );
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
                className="ds-card block space-y-1 p-4 hover:border-primary"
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        {back}
        <SkipButton current={r.id} />
      </div>
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-[16rem_minmax(0,1fr)_minmax(0,1fr)]">
        <QueueColumn current={r.id} />
        <section className="ds-card p-3" data-testid="v1-admin-photo">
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
          <section className="space-y-1 ds-card p-4 text-sm" data-testid="v1-admin-fields">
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
