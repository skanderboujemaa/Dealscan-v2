import { DeleteReceiptButton } from "@/components/dealscan/delete-receipt-button";
import { createFileRoute, Link } from "@tanstack/react-router";
import { V1ReceiptDetail } from "@/components/v1/receipts-v1";
import { useAppMode } from "@/hooks/use-app-mode";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { ArrowLeft, Check, Circle, CircleDashed, X } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/dealscan/app-shell";
import { OriginalDocumentButton } from "@/components/dealscan/original-document";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { correctReceiptItem, correctReceiptPurchaseDate, getReceiptEngineState } from "@/lib/receipts.functions";
import { getMonitoringPilot, selectMonitoringPilot } from "@/lib/monitoring-pilot.functions";
import { pilotButton, type PilotState } from "@/lib/monitoring-pilot";
import type { Monitor } from "@/lib/watch-status";
import { useLocale } from "@/hooks/use-locale";
import { pageTitle, translate } from "@/lib/i18n";

type L = ReturnType<typeof useLocale>;

export const Route = createFileRoute("/tickets_/$receiptId")({
  head: ({ match: { context: { locale } } }) => ({
    meta: [
      { title: pageTitle(locale, "detail.metaTitle") },
      { name: "description", content: translate(locale, "detail.metaDescription") },
      { property: "og:title", content: pageTitle(locale, "detail.metaTitle") },
      { property: "og:description", content: translate(locale, "detail.metaDescription") },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "robots", content: "noindex" },
    ],
  }),
  // V1 : ?declare=<opportunité> ouvre directement le montant (réponse « Oui » au rappel). Valeur vérifiée.
  validateSearch: (s: Record<string, unknown>): { declare?: string } =>
    typeof s["declare"] === "string" && /^[0-9a-f-]{36}$/.test(s["declare"]) ? { declare: s["declare"] } : {},
  component: ReceiptDetailPage,
});

const MONITORS: Monitor[] = ["active", "drop", "identifying", "source_unavailable", "refresh_failed", "suspended_credits", "suspended_policy", "expired"];
const MONITOR_TONE: Record<Monitor, string> = { active: "text-success", drop: "text-warning-foreground dark:text-warning", identifying: "text-muted-foreground", source_unavailable: "text-muted-foreground",
  refresh_failed: "text-destructive", suspended_credits: "text-destructive", suspended_policy: "text-muted-foreground", expired: "text-muted-foreground" };
type EngineLine = Awaited<ReturnType<typeof getReceiptEngineState>>["lines"][number];
// wait: texte affiché tant que les résultats réels ne sont pas disponibles; jamais une valeur supposée.
type EngineCtx = { l: L; map: Map<string, EngineLine>; wait: string | null; stopped: boolean; pilot?: PilotState | undefined; pilotPending?: boolean; selectPilot?: (id:string)=>void };
const WEIGHT_RE = /\d+[,.]\d+\s*(kg|g|lb)\b/i;
const ACCOUNTING_KINDS = new Set(["subtotal", "tax", "total", "payment", "change", "deposit", "discount", "fee"]);
const RECEIPT_STEPS: { checkpoint: string }[] = [
  { checkpoint: "received" }, { checkpoint: "knowledge_checked" }, { checkpoint: "ocr_completed" }, { checkpoint: "extraction_validated" },
  { checkpoint: "normalized" }, { checkpoint: "duplicate_checked" }, { checkpoint: "completed" },
];
const stepLabel = (l: L, checkpoint: string) => (checkpoint === "ocr_completed" ? l.t("tickets.stepOcr") : l.code("checkpoint", checkpoint));

type Item = {
  id: string; line_number: number; line_kind: string; raw_description: string; normalized_description: string;
  merchant_reference: string | null; upc: string | null; ean: string | null; sku: string | null;
  quantity: number | null; unit_price: number | null; total_price: number | null; status: string;
  original_values: unknown; corrected_at: string | null;
  identification_status: string; products: { name: string | null; brand: string | null; quantity_label: string | null; gtin: string } | null;
};

function ReceiptDetailPage() {
  const { t } = useLocale();
  const mode = useAppMode();
  const { receiptId } = Route.useParams();
  const { declare } = Route.useSearch();
  return (
    <AppShell title={t("detail.metaTitle")}>
      {!mode.ready ? null : mode.dataModel === "v1" ? <V1ReceiptDetail receiptId={receiptId} declareFor={declare} /> : <ReceiptDetail />}
    </AppShell>
  );
}

function ReceiptDetail() {
  const { receiptId } = Route.useParams();
  const { user } = useAuth();
  const l = useLocale();
  const { t, tn, code, day, dateTime } = l;
  const STOPPED = t("detail.stopped");
  const { data, isPending, error } = useQuery({
    queryKey: ["receipt", receiptId, user?.id],
    enabled: !!user,
    queryFn: async () => {
      const [receipt, analysis, items, events] = await Promise.all([
        supabase.from("receipts").select("id, status, created_at, purchase_date, original_purchase_date, total_amount, currency, storage_path, mime_type, duplicate_status, merchants(name)").eq("id", receiptId).maybeSingle(),
        supabase.from("receipt_analyses").select("checkpoint, status, model, metrics, reconciliation, last_error, completed_at").eq("receipt_id", receiptId).eq("is_current", true).maybeSingle(),
        supabase.from("receipt_items").select("identification_status, products(name, brand, quantity_label, gtin), id, line_number, line_kind, raw_description, normalized_description, merchant_reference, upc, ean, sku, quantity, unit_price, total_price, status, original_values, corrected_at").eq("receipt_id", receiptId).order("line_number"),
        supabase.from("job_events").select("checkpoint, event, created_at, duration_ms").eq("receipt_id", receiptId).order("created_at"),
      ]);
      for (const r of [receipt, analysis, items, events]) if (r.error) throw r.error;
      return { receipt: receipt.data, analysis: analysis.data, items: (items.data ?? []) as Item[], events: events.data ?? [] };
    },
  });

  const fetchEngine = useServerFn(getReceiptEngineState);
  const engine = useQuery({
    queryKey: ["receipt-engine", receiptId, user?.id],
    enabled: !!user,
    queryFn: () => fetchEngine({ data: { receiptId } }),
  });

  const queryClient = useQueryClient();
  const fetchPilot = useServerFn(getMonitoringPilot);
  const selectPilot = useServerFn(selectMonitoringPilot);
  const pilotKey = ["monitoring-pilot", receiptId, user?.id];
  const pilot = useQuery({queryKey:pilotKey,enabled:!!user,queryFn:()=>fetchPilot({data:{receiptId}}),retry:false});
  const selection = useMutation({mutationFn:(watchId:string)=>selectPilot({data:{watchId}}),
    onSuccess:async()=>{await queryClient.invalidateQueries({queryKey:["monitoring-pilot"]});},
    onError:async()=>{toast.error(t("detail.pilotFailed"));await queryClient.invalidateQueries({queryKey:["monitoring-pilot"]});}});

  if (isPending) return <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-3xl" />)}</div>;
  if (error) return <p className="text-sm text-destructive">{t("detail.loadFailed")}</p>;
  if (!data.receipt) return <p className="text-sm text-muted-foreground">{t("del.notFound")}</p>;

  const { receipt, analysis, items, events } = data;
  const productLines = items.filter((i) => i.line_kind === "product");
  const weightDetails = new Map<string, Item>();
  for (const [index, line] of productLines.entries()) {
    const next = productLines[index + 1];
    if (line.total_price == null && next && next.line_number === line.line_number + 1 && WEIGHT_RE.test(next.raw_description)) weightDetails.set(line.id, next);
  }
  const detailIds = new Set([...weightDetails.values()].map((d) => d.id));
  const products = productLines.filter((i) => !detailIds.has(i.id));
  const accounting = items.filter((i) => ACCOUNTING_KINDS.has(i.line_kind));
  const others = items.filter((i) => i.line_kind !== "product" && !ACCOUNTING_KINDS.has(i.line_kind));
  const reached = new Set(events.map((e) => e.checkpoint));
  if (analysis?.checkpoint) reached.add(analysis.checkpoint);
  const lastReached = Math.max(-1, ...RECEIPT_STEPS.map((s, i) => (reached.has(s.checkpoint) ? i : -1)));
  const failed = analysis?.checkpoint === "failed";
  const stopped = receipt.duplicate_status === "certain";
  const engineLines = engine.data?.lines ?? [];
  const wait = stopped ? STOPPED : engine.isPending ? t("common.pending") : engine.error ? t("detail.unavailable") : null;
  const ctx: EngineCtx = { l, map: new Map(engineLines.map((l) => [l.itemId, l])), wait, stopped, pilot:pilot.data, pilotPending:selection.isPending, selectPilot:(id)=>selection.mutate(id) };
  const idCount = (status: string) => products.filter((i) => i.identification_status === status).length;
  const identified = idCount("confirmed") + idCount("candidate") + idCount("not_identified");
  const signalCount = engineLines.filter((l) => l.signal).length;
  const onlineCount = engineLines.filter((l) => l.online).length;
  const onlineDrops = engineLines.filter((l) => (l.online?.drop ?? 0) > 0).length;
  const opportunityCount = engineLines.filter((l) => l.opportunity).length;
  const nextCheckAt = engine.data?.nextCheckAt ?? null;
  const assessed = engineLines.filter((l) => l.eligibility);
  const claimCount = engineLines.filter((l) => l.claim).length;
  const received = engineLines.reduce((sum, l) => sum + (l.claim?.received ?? 0), 0);
  const feeCount = items.filter((i) => i.line_kind === "fee").length;
  const stageSummary = MONITORS.map((m) => [engineLines.filter((line) => line.monitor === m).length, code("monitorSummary", m)] as const)
    .filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`).join(" · ");
  const fmtMoney = (v: number) => money(l, v, receipt.currency);
  const engineRows: [string, string][] = [
    [t("detail.eng.identification"), stopped ? STOPPED : identified === 0 ? t("common.pending") : wait ?? t("detail.eng.identifiedOf", { n: products.filter((i) => i.identification_status === "confirmed" || !!ctx.map.get(i.id)?.identified).length, total: products.length })],
    [t("detail.eng.prices"), wait ?? (signalCount > 0 ? t("detail.eng.signals", { n: signalCount }) : onlineCount > 0 ? t("detail.eng.online", { n: onlineCount }) : t("detail.eng.noSource"))],
    [t("detail.eng.monitoring"), wait ?? (engineLines.length === 0 ? t("common.none") : stageSummary)],
    [t("detail.eng.nextCheck"), wait ?? (nextCheckAt ? fmtDateTime(l, nextCheckAt) : engine.data?.creditsSuspended ? t("detail.suspendedCredits") : t("detail.notScheduled"))],
    [t("detail.eng.eligibility"), wait ?? (assessed.length === 0 ? t("detail.notAssessed") : t("detail.eng.eligibleCounts", { eligible: assessed.filter((line) => line.eligibility?.status === "eligible").length, toConfirm: assessed.filter((line) => line.eligibility?.status === "to_confirm").length }))],
    [t("detail.eng.opportunities"), wait ?? (opportunityCount > 0 ? tn("detail.eng.potential", opportunityCount) : signalCount > 0 ? t("detail.eng.toCheck", { n: signalCount }) : onlineDrops > 0 ? tn("detail.eng.onlineDrops", onlineDrops) : t("common.none"))],
    [t("detail.eng.claims"), wait ?? (claimCount > 0 ? t("detail.eng.claimsPrepared", { n: claimCount }) : t("common.none"))],
    [t("nav.wallet"), wait ?? (received > 0 ? fmtMoney(received) : t("detail.noReceived"))],
  ];

  return (
    <div className="space-y-5">
      <Link to="/tickets" className="inline-flex items-center gap-1 text-sm text-muted-foreground"><ArrowLeft className="h-4 w-4" /> {t("nav.tickets")}</Link>

      <section className="space-y-2 rounded-3xl border border-border bg-card p-4">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
          <h2 className="truncate text-lg font-semibold">{receipt.merchants?.name ?? t("tickets.unknownMerchant")}</h2>
          <span className="rounded-full bg-warning/15 px-2.5 py-1 text-xs font-semibold text-warning-foreground dark:text-warning">{code("receiptStatus", receipt.status)}</span>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          <Field label={t("refund.purchaseDate")} value={receipt.purchase_date ? day(receipt.purchase_date) : t("detail.notReadOnReceipt")} />
          <Field label={t("detail.importDate")} value={dateTime(receipt.created_at, { dateStyle: "long", timeStyle: "short" })} />
          <Field label={t("refund.receiptTotal")} value={receipt.total_amount != null ? fmtMoney(Number(receipt.total_amount)) : t("common.notRead")} />
          <Field label={t("detail.linesExtracted")} value={`${items.length} (${tn("tickets.w.products", products.length)}${feeCount > 0 ? ` · ${tn("detail.fees", feeCount)}` : ""})`} />
        </dl>
        {receipt.original_purchase_date ? <p className="text-xs text-muted-foreground">{t("detail.dateCorrected", { date: day(receipt.original_purchase_date) })}</p> : null}
        <div className="flex flex-wrap gap-2 pt-1">
          <OriginalDocumentButton path={receipt.storage_path} mimeType={receipt.mime_type} />
          <PurchaseDateEditor receiptId={receipt.id} current={receipt.purchase_date} />
          <DeleteReceiptButton receiptId={receipt.id} returnToList />
        </div>
      </section>

      <section className="space-y-2 rounded-3xl border border-border bg-card p-4">
        <h3 className="font-semibold">{t("detail.steps")}</h3>
        <p className="text-xs text-muted-foreground">{t("detail.readerEngine")}</p>
        <ul className="space-y-1.5 text-sm">
          {RECEIPT_STEPS.map((s) => {
            const done = reached.has(s.checkpoint) || RECEIPT_STEPS.indexOf(s) < lastReached;
            const ev = events.filter((e) => e.checkpoint === s.checkpoint).at(-1);
            return (
              <li key={s.checkpoint} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2">
                {done ? <Check className="h-4 w-4 text-success" /> : <Circle className="h-4 w-4 text-muted-foreground" />}
                <span className={done ? "" : "text-muted-foreground"}>{stepLabel(l, s.checkpoint)}</span>
                <span className="text-xs text-muted-foreground">{ev ? new Date(ev.created_at).toLocaleTimeString(l.locale === "en" ? "en-CA" : "fr-CA", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : done ? "" : t("common.pending")}</span>
              </li>
            );
          })}
          {failed ? <li className="flex items-center gap-2 text-destructive"><X className="h-4 w-4" /> {t("checkpoint.failed")}</li> : null}
        </ul>
        <p className="pt-2 text-xs text-muted-foreground">{t("detail.nextEngines")}</p>
        <ul className="space-y-1.5 text-sm">
          {engineRows.map(([e, state]) => (
            <li key={e} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 text-muted-foreground">
              <CircleDashed className="h-4 w-4" /><span>{e}</span><span className="text-right text-xs">{state}</span>
            </li>
          ))}
        </ul>
      </section>

      {pilot.data?.enabled && <p className="rounded-xl border border-border p-3 text-sm">{t("detail.pilotPreview")}</p>}
      <Tabs defaultValue="products">
        <TabsList className="w-full">
          <TabsTrigger value="products">{t("detail.tabProducts", { n: products.length })}</TabsTrigger>
          <TabsTrigger value="accounting">{t("detail.tabAccounting", { n: accounting.length })}</TabsTrigger>
          <TabsTrigger value="other">{t("detail.tabOther", { n: others.length })}</TabsTrigger>
        </TabsList>
        <TabsContent value="products" className="space-y-3">
          {pilot.data?.enabled && <section className="rounded-2xl bg-primary p-4 text-primary-foreground" aria-live="polite">
            <p className="text-sm font-semibold">{t("detail.pilotAvailable")}</p>
            <p className="text-2xl font-bold">{pilot.data.remaining === null ? t("detail.notConfigured") : `${pilot.data.remaining} / ${pilot.data.granted}`}</p>
            <p className="text-xs">{t("detail.pilotNote")}</p>
          </section>}
          <ItemList l={l} items={products} currency={receipt.currency} receiptId={receipt.id} weightDetails={weightDetails} ctx={ctx} /></TabsContent>
        <TabsContent value="accounting" className="space-y-3"><ItemList l={l} items={accounting} currency={receipt.currency} receiptId={receipt.id} /></TabsContent>
        <TabsContent value="other" className="space-y-3"><ItemList l={l} items={others} currency={receipt.currency} receiptId={receipt.id} /></TabsContent>
      </Tabs>
    </div>
  );
}

/** Statut réel de la surveillance, calculé par le serveur : jamais « active » sans vérification possible. */
function watchLabel(l: L, line: EngineLine) {
  const { t, code } = l;
  if (line.monitor === "expired" || line.monitor === "suspended_policy") return code("monitor", line.monitor);
  const until = t("detail.until", { date: l.day(line.watchUntil) });
  if (line.eligibility?.status === "eligible") return `${t("detail.adjEligible")}${until}`;
  if (line.signal) return `${line.eligibility ? t("detail.oppToCheck") : t("monitor.drop")}${until}`;
  return `${code("monitor", line.monitor)}${until}`;
}

function fmtDateTime(l: L, iso: string) {
  return l.dateTime(iso);
}

/** Lieu réel du prix en ligne : le magasin retourné par la source, jamais celui du ticket s'il diffère. */
function onlinePlace(l: L, o: NonNullable<EngineLine["online"]>) {
  const { t } = l;
  const place = [o.location, o.store ? t("refund.store", { store: o.store }) : null].filter(Boolean).join(", ") || t("detail.placeUnknown");
  return o.localized ? t("detail.ticketStore", { place }) : t("detail.notTicketStore", { place });
}

function Field({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`break-words ${muted ? "text-muted-foreground" : ""}`}>{value}</dd>
    </div>
  );
}

function PurchaseDateEditor({ receiptId, current }: { receiptId: string; current: string | null }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(current ?? "");
  const qc = useQueryClient();
  const save = useServerFn(correctReceiptPurchaseDate);
  const { t } = useLocale();
  const m = useMutation({
    mutationFn: () => save({ data: { receiptId, purchaseDate: value } }),
    onSuccess: () => { toast.success(t("detail.dateFixed")); setEditing(false); void qc.invalidateQueries({ queryKey: ["receipt", receiptId] }); void qc.invalidateQueries({ queryKey: ["receipts"] }); },
    onError: () => toast.error(t("detail.fixFailed")),
  });
  if (!editing) return <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>{t("detail.fixDate")}</Button>;
  return (
    <div className="flex items-center gap-2">
      <Input type="date" aria-label={t("refund.purchaseDate")} value={value} onChange={(e) => setValue(e.target.value)} className="h-9 w-auto" />
      <Button size="sm" disabled={!value || m.isPending} onClick={() => m.mutate()}>{t("common.save")}</Button>
      <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>{t("common.cancel")}</Button>
    </div>
  );
}

function ItemList({ l, items, currency, receiptId, ctx, weightDetails }: { l: L; items: Item[]; currency: string | null; receiptId: string; ctx?: EngineCtx; weightDetails?: Map<string, Item> }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{l.t("detail.noLines")}</p>;
  return <ul className="space-y-3">{items.map((i) => <ItemCard key={i.id} l={l} item={i} weight={weightDetails?.get(i.id) ?? null} currency={currency} receiptId={receiptId} ctx={ctx ?? null} />)}</ul>;
}

function money(l: L, v: number | null, currency: string | null) {
  return v == null ? l.t("common.notRead") : l.money(Math.round(Number(v) * 100), currency ?? undefined);
}

function ItemCard({ l, item, weight, currency: cur, receiptId, ctx }: { l: L; item: Item; weight: Item | null; currency: string | null; receiptId: string; ctx: EngineCtx | null }) {
  const { t, tn, code } = l;
  const m = (v: number | null) => money(l, v, cur);
  const fmtDate = (d: string) => l.day(d);
  const product = item.products;
  const line = ctx?.map.get(item.id);
  const wait = ctx?.wait ?? null;
  const paid = weight?.total_price ?? item.total_price;
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const control = item.line_kind === "product" ? pilotButton(ctx?.pilot, item.id, !!ctx?.pilotPending) : null;
  const codes = [item.upc && `UPC ${item.upc}`, item.ean && `EAN ${item.ean}`, item.sku && `SKU ${item.sku}`].filter(Boolean).join(" · ");
  return (
    <li className="rounded-3xl border border-border bg-card p-4">
      <div className="flex items-start gap-2">
      <button type="button" className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-start gap-3 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <div className="min-w-0">
          <p className="truncate font-medium">{item.raw_description}</p>
          {ctx && !wait && (product?.name ?? line?.online?.title) ? <p className="truncate text-sm text-muted-foreground">{product?.name ?? line?.online?.title}</p> : null}
          <p className="text-xs text-muted-foreground">
            {t("detail.line", { n: item.line_number })} · {code("kind", item.line_kind)}
            {weight ? t("detail.weighed") : ""}
            {item.status === "user_corrected" ? t("detail.userCorrected") : item.status === "needs_review" ? t("detail.toCheck") : ""}
          </p>
          {ctx && !ctx.pilot?.enabled && !wait && line ? (
            <p className={`text-xs font-semibold ${MONITOR_TONE[line.monitor]}`}>
              {code("monitor", line.monitor)}{line.online ? t("detail.recordedOn", { price: m(line.online.price), date: fmtDateTime(l, line.lastCheckedAt ?? line.online.observedAt) }) : ""}
            </p>
          ) : null}
        </div>
        <span className="font-semibold">{m(paid)}</span>
      </button>
      {control && <Button type="button" size="sm" className="h-auto max-w-[42%] shrink-0 whitespace-normal bg-primary px-2 py-2 text-center text-primary-foreground" disabled={control.disabled} onClick={()=>{if(control.watchId && !control.disabled)ctx?.selectPilot?.(control.watchId);}}>{t(`pilot.${control.code}`)}</Button>}
      </div>
      {open ? (
        <div className="mt-3 space-y-3 border-t border-border pt-3">
          {editing ? <ItemEditor item={item} receiptId={receiptId} onDone={() => setEditing(false)} /> : (
            <>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                <Field label={t("detail.origDesc")} value={item.raw_description} />
                <Field label={t("detail.ref")} value={item.merchant_reference ?? t("common.notReadF")} />
                <Field label={t("refund.quantity")} value={weight ? weight.raw_description : item.quantity != null ? String(item.quantity) : t("common.notReadF")} />
                <Field label={t("refund.paid")} value={m(paid)} />
                {item.unit_price != null ? <Field label={t("detail.unitPrice")} value={m(item.unit_price)} /> : null}
                {ctx ? (
                  <>
                    <Field label={t("detail.fullDesc")} value={product?.name ?? line?.online?.title ?? t("common.unknownF")} muted={!product?.name && !line?.online?.title} />
                    <Field label={t("detail.brandFormat")} value={[product?.brand, product?.quantity_label].filter(Boolean).join(" · ") || t("common.unknown")} muted={!product?.brand && !product?.quantity_label} />
                    <Field label={t("detail.codes")} value={codes || (product ? t("detail.barcode", { gtin: product.gtin }) : t("common.notRead"))} muted={!codes && !product} />
                    <Field label={t("detail.idStatus")} value={ctx.stopped ? t("detail.stopped") : code("idStatus", item.identification_status)} />
                    <Field label={t("detail.priceSource")} value={wait ?? line?.signal?.source ?? (line?.online ? t("detail.onlinePriceOf", { site: line.online.site ?? t("detail.ofRetailer") }) : t("detail.noSourceYet"))} muted={!line?.signal?.source && !line?.online} />
                    {!wait && line?.online ? (
                      <>
                        <Field label={t("detail.identityProof")} value={t("detail.identityProofValue", { upc: line.online.upc ?? t("detail.notReadLower"), site: line.online.site ?? t("detail.ofRetailer"), itemId: line.online.itemId })} />
                        <Field label={t("detail.onlineNow")} value={`${m(line.online.price)}${line.online.promotion ? ` · ${line.online.promotion}` : ""}${line.online.wasPrice != null ? t("detail.before", { price: m(line.online.wasPrice) }) : ""}`} />
                        <Field label={t("detail.onlineReading")} value={`${fmtDateTime(l, line.online.observedAt)} · ${tn("detail.readings", line.online.readings)}${line.online.previousPrice != null ? t("detail.previous", { price: m(line.online.previousPrice) }) : ""}`} />
                        <Field label={t("detail.onlinePlace")} value={onlinePlace(l, line.online)} />
                        <Field label={t("detail.gap")} value={line.online.drop > 0 ? t("detail.gapLess", { amount: m(line.online.drop) }) : t("detail.noOnlineDrop")} muted={line.online.drop <= 0} />
                      </>
                    ) : null}
                    <Field label={t("detail.verified")} value={wait ?? (line?.verification?.passed && line.verification.unitPrice != null ? m(line.verification.unitPrice) : t("detail.noVerified"))} muted={!line?.verification?.passed} />
                    <Field label={t("detail.lastReading")} value={wait ?? (line?.signal ? (line.signal.observedOn ? t("detail.indicativeOn", { price: m(line.signal.unitPrice), date: fmtDate(line.signal.observedOn) }) : t("detail.indicative", { price: m(line.signal.unitPrice) })) : t("detail.noReading"))} muted={!line?.signal} />
                    <Field label={t("detail.watchStatus")} value={wait ?? (line ? watchLabel(l, line) : t("detail.noWatch"))} muted={line?.watchStatus !== "watching"} />
                    <Field label={t("detail.nextCheck")} value={wait ?? (line?.lineNextCheckAt ? fmtDateTime(l, line.lineNextCheckAt) : line?.monitor === "suspended_credits" ? t("detail.suspendedCredits") : line?.monitor === "identifying" ? t("detail.afterIdentification") : t("detail.notScheduled"))} muted={!line?.lineNextCheckAt} />
                    <Field label={t("detail.watchEnd")} value={wait ?? (line ? fmtDate(line.watchUntil) : t("detail.noWatch"))} muted={!line} />
                    <Field label={t("detail.priceDiff")} value={wait ?? (line?.signal ? m(line.signal.difference) : t("detail.noDiff"))} muted={!line?.signal} />
                    <Field label={t("detail.eng.eligibility")} value={wait ?? (line?.eligibility ? code("eligibility", line.eligibility.status) : t("detail.notAssessed"))} muted={!line?.eligibility} />
                    <Field label={t("detail.potential")} value={wait ?? (line?.opportunity ? t("detail.potentialValue", { amount: m(line.opportunity.amount), date: fmtDate(line.opportunity.claimDeadline) }) : line?.eligibility ? m(line.eligibility.potentialAmount) : t("common.none"))} muted={!line?.eligibility && !line?.opportunity} />
                    <Field label={t("detail.received")} value={wait ?? (line?.claim ? m(line.claim.received) : t("common.none"))} muted={!line?.claim} />
                  </>
                ) : null}
              </dl>
              {!wait && line?.opportunity ? (
                <Link to="/remboursements/$opportunityId" params={{ opportunityId: line.opportunity.id }} className="block rounded-2xl bg-warning/15 px-3 py-2 text-sm font-semibold text-warning-foreground dark:text-warning">
                  {t("detail.seeCard")}
                </Link>
              ) : null}
              {weight ? <p className="text-xs text-muted-foreground">{t("detail.weighedNote", { n: weight.line_number })}</p> : null}
              {item.corrected_at ? <p className="text-xs text-muted-foreground">{t("detail.originalKept")}</p> : null}
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>{t("detail.fixLine")}</Button>
            </>
          )}
        </div>
      ) : null}
    </li>
  );
}

function ItemEditor({ item, receiptId, onDone }: { item: Item; receiptId: string; onDone: () => void }) {
  const [desc, setDesc] = useState(item.raw_description);
  const [ref, setRef] = useState(item.merchant_reference ?? "");
  const [qty, setQty] = useState(item.quantity != null ? String(item.quantity) : "");
  const [price, setPrice] = useState(item.total_price != null ? String(item.total_price) : "");
  const qc = useQueryClient();
  const save = useServerFn(correctReceiptItem);
  const { t } = useLocale();
  const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(",", ".")));
  const m = useMutation({
    mutationFn: () => save({ data: { itemId: item.id, raw_description: desc, merchant_reference: ref.trim() || null, quantity: num(qty), total_price: num(price) } }),
    onSuccess: () => { toast.success(t("detail.lineFixed")); onDone(); void qc.invalidateQueries({ queryKey: ["receipt", receiptId] }); },
    onError: () => toast.error(t("detail.lineFixFailed")),
  });
  const invalid = !desc.trim() || [qty, price].some((v) => v.trim() !== "" && Number.isNaN(Number(v.replace(",", "."))));
  return (
    <div className="space-y-2">
      <Input aria-label={t("detail.description")} value={desc} onChange={(e) => setDesc(e.target.value)} />
      <Input aria-label={t("detail.reference")} placeholder={t("detail.reference")} value={ref} onChange={(e) => setRef(e.target.value)} />
      <div className="grid grid-cols-2 gap-2">
        <Input aria-label={t("refund.quantity")} inputMode="decimal" placeholder={t("refund.quantity")} value={qty} onChange={(e) => setQty(e.target.value)} />
        <Input aria-label={t("refund.paid")} inputMode="decimal" placeholder={t("refund.paid")} value={price} onChange={(e) => setPrice(e.target.value)} />
      </div>
      <div className="flex gap-2">
        <Button size="sm" disabled={invalid || m.isPending} onClick={() => m.mutate()}>{t("common.save")}</Button>
        <Button size="sm" variant="ghost" onClick={onDone}>{t("common.cancel")}</Button>
      </div>
    </div>
  );
}
