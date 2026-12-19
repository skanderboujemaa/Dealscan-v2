import { DeleteReceiptButton } from "@/components/dealscan/delete-receipt-button";
import { createFileRoute, Link } from "@tanstack/react-router";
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
import { RECEIPT_STATUS_LABELS } from "@/lib/receipt-file";
import { correctReceiptItem, correctReceiptPurchaseDate, getReceiptEngineState } from "@/lib/receipts.functions";
import { formatMoney } from "@/lib/wallet";
import { getMonitoringPilot, selectMonitoringPilot } from "@/lib/monitoring-pilot.functions";
import { pilotButton, type PilotState } from "@/lib/monitoring-pilot";
import { MONITOR_LABELS, type Monitor } from "@/lib/watch-status";

export const Route = createFileRoute("/tickets_/$receiptId")({
  head: () => ({
    meta: [
      { title: "Détail du ticket — DealScan" },
      { name: "description", content: "Lignes extraites et état de chaque moteur DealScan." },
      { property: "og:title", content: "Détail du ticket — DealScan" },
      { property: "og:description", content: "Lignes extraites et état de chaque moteur DealScan." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: ReceiptDetailPage,
});

const STOPPED = "Arrêté — doublon";
const ID_LABELS: Record<string, string> = { confirmed: "Confirmé", candidate: "Candidat", not_identified: "Non identifié", pending: "En attente" };
const WATCH_LABELS: Record<string, string> = { watching: "Active", policy_unknown: "Suspendue — politique inconnue", expired: "Terminée" };
const MONITOR_SUMMARY: Record<Monitor, string> = { active: "en surveillance active", drop: "avec baisse détectée", identifying: "en identification", source_unavailable: "sans source",
  refresh_failed: "en actualisation échouée", suspended_credits: "suspendues faute de crédits", suspended_policy: "suspendues (politique inconnue)", expired: "expirées" };
const MONITOR_TONE: Record<Monitor, string> = { active: "text-success", drop: "text-warning-foreground dark:text-warning", identifying: "text-muted-foreground", source_unavailable: "text-muted-foreground",
  refresh_failed: "text-destructive", suspended_credits: "text-destructive", suspended_policy: "text-muted-foreground", expired: "text-muted-foreground" };
const ELIGIBILITY_LABELS: Record<string, string> = { eligible: "Admissible", to_confirm: "À confirmer", not_eligible: "Non admissible", policy_unknown: "Politique inconnue" };
type EngineLine = Awaited<ReturnType<typeof getReceiptEngineState>>["lines"][number];
// wait: texte affiché tant que les résultats réels ne sont pas disponibles; jamais une valeur supposée.
type EngineCtx = { map: Map<string, EngineLine>; wait: string | null; stopped: boolean; pilot?: PilotState | undefined; pilotPending?: boolean; selectPilot?: (id:string)=>void };
const WEIGHT_RE = /\d+[,.]\d+\s*(kg|g|lb)\b/i;
const ACCOUNTING_KINDS = new Set(["subtotal", "tax", "total", "payment", "change", "deposit", "discount", "fee"]);
const KIND_LABELS: Record<string, string> = {
  product: "Produit", subtotal: "Sous-total", tax: "Taxe", total: "Total", payment: "Paiement",
  change: "Monnaie", deposit: "Consigne", discount: "Rabais", other: "Autre ligne", fee: "Frais de caisse — Non surveillé",
};
const RECEIPT_STEPS: { checkpoint: string; label: string }[] = [
  { checkpoint: "received", label: "Ticket reçu" },
  { checkpoint: "knowledge_checked", label: "Connaissances internes consultées" },
  { checkpoint: "ocr_completed", label: "Texte lu (OCR)" },
  { checkpoint: "extraction_validated", label: "Lignes validées" },
  { checkpoint: "normalized", label: "Lignes normalisées" },
  { checkpoint: "duplicate_checked", label: "Doublons vérifiés" },
  { checkpoint: "completed", label: "Lecture terminée" },
];

type Item = {
  id: string; line_number: number; line_kind: string; raw_description: string; normalized_description: string;
  merchant_reference: string | null; upc: string | null; ean: string | null; sku: string | null;
  quantity: number | null; unit_price: number | null; total_price: number | null; status: string;
  original_values: unknown; corrected_at: string | null;
  identification_status: string; products: { name: string | null; brand: string | null; quantity_label: string | null; gtin: string } | null;
};

function ReceiptDetailPage() {
  return (
    <AppShell title="Détail du ticket">
      <ReceiptDetail />
    </AppShell>
  );
}

function ReceiptDetail() {
  const { receiptId } = Route.useParams();
  const { user } = useAuth();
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
    onError:async()=>{toast.error("Sélection non confirmée. Vérifiez votre quota.");await queryClient.invalidateQueries({queryKey:["monitoring-pilot"]});}});

  if (isPending) return <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-3xl" />)}</div>;
  if (error) return <p className="text-sm text-destructive">Impossible de charger ce ticket. Réessayez dans un instant.</p>;
  if (!data.receipt) return <p className="text-sm text-muted-foreground">Ticket introuvable.</p>;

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
  const wait = stopped ? STOPPED : engine.isPending ? "En attente" : engine.error ? "Indisponible" : null;
  const ctx: EngineCtx = { map: new Map(engineLines.map((l) => [l.itemId, l])), wait, stopped, pilot:pilot.data, pilotPending:selection.isPending, selectPilot:(id)=>selection.mutate(id) };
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
  const stageSummary = (Object.keys(MONITOR_SUMMARY) as Monitor[]).map((m) => [engineLines.filter((l) => l.monitor === m).length, MONITOR_SUMMARY[m]] as const)
    .filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`).join(" · ");
  const engineRows: [string, string][] = [
    ["Identification des produits", stopped ? STOPPED : identified === 0 ? "En attente" : wait ?? `${products.filter((i) => i.identification_status === "confirmed" || !!ctx.map.get(i.id)?.identified).length} identifiés sur ${products.length}`],
    ["Découverte des prix", wait ?? (signalCount > 0 ? `${signalCount} prix indicatifs` : onlineCount > 0 ? `${onlineCount} prix en ligne relevés (indicatifs)` : "En attente de source de prix")],
    ["Surveillance des prix", wait ?? (engineLines.length === 0 ? "Aucune" : stageSummary)],
    ["Prochaine vérification automatique", wait ?? (nextCheckAt ? fmtDateTime(nextCheckAt) : engine.data?.creditsSuspended ? "Suspendue faute de crédits" : "Non programmée")],
    ["Admissibilité commerciale", wait ?? (assessed.length === 0 ? "Non évaluée" : `${assessed.filter((l) => l.eligibility?.status === "eligible").length} admissibles · ${assessed.filter((l) => l.eligibility?.status === "to_confirm").length} à confirmer`)],
    ["Opportunités", wait ?? (opportunityCount > 0 ? `${opportunityCount} remboursement${opportunityCount > 1 ? "s" : ""} potentiel${opportunityCount > 1 ? "s" : ""} — à confirmer en magasin` : signalCount > 0 ? `${signalCount} à vérifier` : onlineDrops > 0 ? `${onlineDrops} baisse${onlineDrops > 1 ? "s" : ""} en ligne à confirmer en magasin` : "Aucune")],
    ["Réclamations et remboursements", wait ?? (claimCount > 0 ? `${claimCount} préparées` : "Aucune")],
    ["Wallet", wait ?? (received > 0 ? formatMoney(Math.round(received * 100), receipt.currency) : "Aucun montant reçu")],
  ];

  return (
    <div className="space-y-5">
      <Link to="/tickets" className="inline-flex items-center gap-1 text-sm text-muted-foreground"><ArrowLeft className="h-4 w-4" /> Mes tickets</Link>

      <section className="space-y-2 rounded-3xl border border-border bg-card p-4">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
          <h2 className="truncate text-lg font-semibold">{receipt.merchants?.name ?? "Enseigne à identifier"}</h2>
          <span className="rounded-full bg-warning/15 px-2.5 py-1 text-xs font-semibold text-warning-foreground dark:text-warning">{RECEIPT_STATUS_LABELS[receipt.status] ?? receipt.status}</span>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          <Field label="Date d'achat" value={receipt.purchase_date ? fmtDate(receipt.purchase_date) : "Non lue sur le ticket"} />
          <Field label="Date d'importation" value={new Date(receipt.created_at).toLocaleString("fr-CA", { dateStyle: "long", timeStyle: "short" })} />
          <Field label="Total du ticket" value={receipt.total_amount != null ? formatMoney(Math.round(Number(receipt.total_amount) * 100), receipt.currency) : "Non lu"} />
          <Field label="Lignes extraites" value={`${items.length} (${products.length} produit${products.length > 1 ? "s" : ""}${feeCount > 0 ? ` · ${feeCount} frais de caisse` : ""})`} />
        </dl>
        {receipt.original_purchase_date ? <p className="text-xs text-muted-foreground">Date corrigée par vous (lue : {fmtDate(receipt.original_purchase_date)}).</p> : null}
        <div className="flex flex-wrap gap-2 pt-1">
          <OriginalDocumentButton path={receipt.storage_path} mimeType={receipt.mime_type} />
          <PurchaseDateEditor receiptId={receipt.id} current={receipt.purchase_date} />
          <DeleteReceiptButton receiptId={receipt.id} returnToList />
        </div>
      </section>

      <section className="space-y-2 rounded-3xl border border-border bg-card p-4">
        <h3 className="font-semibold">Étapes de traitement</h3>
        <p className="text-xs text-muted-foreground">Moteur de lecture des tickets</p>
        <ul className="space-y-1.5 text-sm">
          {RECEIPT_STEPS.map((s) => {
            const done = reached.has(s.checkpoint) || RECEIPT_STEPS.indexOf(s) < lastReached;
            const ev = events.filter((e) => e.checkpoint === s.checkpoint).at(-1);
            return (
              <li key={s.checkpoint} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2">
                {done ? <Check className="h-4 w-4 text-success" /> : <Circle className="h-4 w-4 text-muted-foreground" />}
                <span className={done ? "" : "text-muted-foreground"}>{s.label}</span>
                <span className="text-xs text-muted-foreground">{ev ? new Date(ev.created_at).toLocaleTimeString("fr-CA", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : done ? "" : "En attente"}</span>
              </li>
            );
          })}
          {failed ? <li className="flex items-center gap-2 text-destructive"><X className="h-4 w-4" /> Analyse interrompue</li> : null}
        </ul>
        <p className="pt-2 text-xs text-muted-foreground">Moteurs suivants</p>
        <ul className="space-y-1.5 text-sm">
          {engineRows.map(([e, state]) => (
            <li key={e} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 text-muted-foreground">
              <CircleDashed className="h-4 w-4" /><span>{e}</span><span className="text-right text-xs">{state}</span>
            </li>
          ))}
        </ul>
      </section>

      {pilot.data?.enabled && <p className="rounded-xl border border-border p-3 text-sm">Aperçu isolé : les données de prix et remboursements déjà présentes sont historiques. Le pilote ne lance aucune surveillance réelle.</p>}
      <Tabs defaultValue="products">
        <TabsList className="w-full">
          <TabsTrigger value="products">Produits ({products.length})</TabsTrigger>
          <TabsTrigger value="accounting">Comptables ({accounting.length})</TabsTrigger>
          <TabsTrigger value="other">Autres ({others.length})</TabsTrigger>
        </TabsList>
        <TabsContent value="products" className="space-y-3">
          {pilot.data?.enabled && <section className="rounded-2xl bg-primary p-4 text-primary-foreground" aria-live="polite">
            <p className="text-sm font-semibold">Surveillances disponibles</p>
            <p className="text-2xl font-bold">{pilot.data.remaining === null ? "Non configuré" : `${pilot.data.remaining} / ${pilot.data.granted}`}</p>
            <p className="text-xs">Pilote isolé · autorisation de surveillance · aucun relevé réel ni paiement.</p>
          </section>}
          <ItemList items={products} currency={receipt.currency} receiptId={receipt.id} weightDetails={weightDetails} ctx={ctx} /></TabsContent>
        <TabsContent value="accounting" className="space-y-3"><ItemList items={accounting} currency={receipt.currency} receiptId={receipt.id} /></TabsContent>
        <TabsContent value="other" className="space-y-3"><ItemList items={others} currency={receipt.currency} receiptId={receipt.id} /></TabsContent>
      </Tabs>
    </div>
  );
}

/** Statut réel de la surveillance, calculé par le serveur : jamais « active » sans vérification possible. */
function watchLabel(line: EngineLine) {
  if (line.monitor === "expired" || line.monitor === "suspended_policy") return MONITOR_LABELS[line.monitor];
  const until = ` — jusqu'au ${fmtDate(line.watchUntil)}`;
  if (line.eligibility?.status === "eligible") return `Ajustement admissible${until}`;
  if (line.signal) return `${line.eligibility ? "Opportunité à vérifier" : "Baisse détectée"}${until}`;
  return `${MONITOR_LABELS[line.monitor]}${until}`;
}

function fmtDateTime(iso: string) {
  return new Date(iso).toLocaleString("fr-CA", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
}

/** Lieu réel du prix en ligne : le magasin retourné par la source, jamais celui du ticket s'il diffère. */
function onlinePlace(o: NonNullable<EngineLine["online"]>) {
  const place = [o.location, o.store ? `magasin ${o.store}` : null].filter(Boolean).join(", ") || "lieu non précisé";
  return o.localized ? `${place} — magasin du ticket` : `${place} — pas le magasin du ticket`;
}

function fmtDate(d: string) {
  return new Date(`${d}T12:00:00`).toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" });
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
  const m = useMutation({
    mutationFn: () => save({ data: { receiptId, purchaseDate: value } }),
    onSuccess: () => { toast.success("Date d'achat corrigée."); setEditing(false); void qc.invalidateQueries({ queryKey: ["receipt", receiptId] }); void qc.invalidateQueries({ queryKey: ["receipts"] }); },
    onError: () => toast.error("Correction impossible."),
  });
  if (!editing) return <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Corriger la date d'achat</Button>;
  return (
    <div className="flex items-center gap-2">
      <Input type="date" aria-label="Date d'achat" value={value} onChange={(e) => setValue(e.target.value)} className="h-9 w-auto" />
      <Button size="sm" disabled={!value || m.isPending} onClick={() => m.mutate()}>Enregistrer</Button>
      <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Annuler</Button>
    </div>
  );
}

function ItemList({ items, currency, receiptId, ctx, weightDetails }: { items: Item[]; currency: string | null; receiptId: string; ctx?: EngineCtx; weightDetails?: Map<string, Item> }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">Aucune ligne dans cette catégorie.</p>;
  return <ul className="space-y-3">{items.map((i) => <ItemCard key={i.id} item={i} weight={weightDetails?.get(i.id) ?? null} currency={currency} receiptId={receiptId} ctx={ctx ?? null} />)}</ul>;
}

function money(v: number | null, currency: string | null) {
  return v == null ? "Non lu" : formatMoney(Math.round(Number(v) * 100), currency ?? undefined);
}

function ItemCard({ item, weight, currency, receiptId, ctx }: { item: Item; weight: Item | null; currency: string | null; receiptId: string; ctx: EngineCtx | null }) {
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
            Ligne {item.line_number} · {KIND_LABELS[item.line_kind] ?? item.line_kind}
            {weight ? " · pesé" : ""}
            {item.status === "user_corrected" ? " · corrigée par vous" : item.status === "needs_review" ? " · à vérifier" : ""}
          </p>
          {ctx && !ctx.pilot?.enabled && !wait && line ? (
            <p className={`text-xs font-semibold ${MONITOR_TONE[line.monitor]}`}>
              {MONITOR_LABELS[line.monitor]}{line.online ? ` · ${money(line.online.price, currency)} relevé le ${fmtDateTime(line.lastCheckedAt ?? line.online.observedAt)}` : ""}
            </p>
          ) : null}
        </div>
        <span className="font-semibold">{money(paid, currency)}</span>
      </button>
      {control && <Button type="button" size="sm" className="h-auto max-w-[42%] shrink-0 whitespace-normal bg-primary px-2 py-2 text-center text-primary-foreground" disabled={control.disabled} onClick={()=>{if(control.watchId && !control.disabled)ctx?.selectPilot?.(control.watchId);}}>{control.label}</Button>}
      </div>
      {open ? (
        <div className="mt-3 space-y-3 border-t border-border pt-3">
          {editing ? <ItemEditor item={item} receiptId={receiptId} onDone={() => setEditing(false)} /> : (
            <>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                <Field label="Désignation originale" value={item.raw_description} />
                <Field label="Référence extraite" value={item.merchant_reference ?? "Non lue"} />
                <Field label="Quantité" value={weight ? weight.raw_description : item.quantity != null ? String(item.quantity) : "Non lue"} />
                <Field label="Prix payé" value={money(paid, currency)} />
                {item.unit_price != null ? <Field label="Prix unitaire" value={money(item.unit_price, currency)} /> : null}
                {ctx ? (
                  <>
                    <Field label="Désignation complète" value={product?.name ?? line?.online?.title ?? "Inconnue"} muted={!product?.name && !line?.online?.title} />
                    <Field label="Marque, format, variante" value={[product?.brand, product?.quantity_label].filter(Boolean).join(" · ") || "Inconnu"} muted={!product?.brand && !product?.quantity_label} />
                    <Field label="UPC / EAN / SKU" value={codes || (product ? `Code-barres ${product.gtin}` : "Non lu")} muted={!codes && !product} />
                    <Field label="Statut d'identification" value={ctx.stopped ? STOPPED : ID_LABELS[item.identification_status] ?? "En attente"} />
                    <Field label="Source tarifaire" value={wait ?? line?.signal?.source ?? (line?.online ? `Prix en ligne ${line.online.site ?? "de l'enseigne"}` : "En attente de source")} muted={!line?.signal?.source && !line?.online} />
                    {!wait && line?.online ? (
                      <>
                        <Field label="Preuve d'identité" value={`Code-barres ${line.online.upc ?? "non lu"} lu sur la fiche ${line.online.site ?? "de l'enseigne"} ${line.online.itemId}`} />
                        <Field label="Prix en ligne actuel" value={`${money(line.online.price, currency)}${line.online.promotion ? ` · ${line.online.promotion}` : ""}${line.online.wasPrice != null ? ` · avant ${money(line.online.wasPrice, currency)}` : ""}`} />
                        <Field label="Relevé du prix en ligne" value={`${fmtDateTime(line.online.observedAt)} · ${line.online.readings} relevé${line.online.readings > 1 ? "s" : ""}${line.online.previousPrice != null ? ` · précédent ${money(line.online.previousPrice, currency)}` : ""}`} />
                        <Field label="Lieu du prix en ligne" value={onlinePlace(line.online)} />
                        <Field label="Écart avec le prix payé" value={line.online.drop > 0 ? `${money(line.online.drop, currency)} de moins en ligne — à confirmer en magasin` : "Aucune baisse en ligne"} muted={line.online.drop <= 0} />
                      </>
                    ) : null}
                    <Field label="Prix actuel vérifié" value={wait ?? (line?.verification?.passed && line.verification.unitPrice != null ? money(line.verification.unitPrice, currency) : "Aucun prix vérifié")} muted={!line?.verification?.passed} />
                    <Field label="Dernier relevé" value={wait ?? (line?.signal ? `${money(line.signal.unitPrice, currency)} — prix indicatif${line.signal.observedOn ? ` du ${fmtDate(line.signal.observedOn)}` : ""}` : "Aucun relevé")} muted={!line?.signal} />
                    <Field label="Statut de surveillance" value={wait ?? (line ? watchLabel(line) : "Aucune surveillance")} muted={line?.watchStatus !== "watching"} />
                    <Field label="Prochaine vérification" value={wait ?? (line?.lineNextCheckAt ? fmtDateTime(line.lineNextCheckAt) : line?.monitor === "suspended_credits" ? "Suspendue faute de crédits" : line?.monitor === "identifying" ? "Dès l'identification du produit" : "Non programmée")} muted={!line?.lineNextCheckAt} />
                    <Field label="Fin de la surveillance" value={wait ?? (line ? fmtDate(line.watchUntil) : "Aucune surveillance")} muted={!line} />
                    <Field label="Différence de prix" value={wait ?? (line?.signal ? money(line.signal.difference, currency) : "Aucune différence relevée")} muted={!line?.signal} />
                    <Field label="Admissibilité commerciale" value={wait ?? (line?.eligibility ? ELIGIBILITY_LABELS[line.eligibility.status] ?? line.eligibility.status : "Non évaluée")} muted={!line?.eligibility} />
                    <Field label="Remboursement potentiel" value={wait ?? (line?.opportunity ? `${money(line.opportunity.amount, currency)} — à confirmer en magasin, avant le ${fmtDate(line.opportunity.claimDeadline)}` : line?.eligibility ? money(line.eligibility.potentialAmount, currency) : "Aucun")} muted={!line?.eligibility && !line?.opportunity} />
                    <Field label="Remboursement reçu" value={wait ?? (line?.claim ? money(line.claim.received, currency) : "Aucun")} muted={!line?.claim} />
                  </>
                ) : null}
              </dl>
              {!wait && line?.opportunity ? (
                <Link to="/remboursements/$opportunityId" params={{ opportunityId: line.opportunity.id }} className="block rounded-2xl bg-warning/15 px-3 py-2 text-sm font-semibold text-warning-foreground dark:text-warning">
                  Remboursement potentiel — À confirmer en magasin · Voir la fiche
                </Link>
              ) : null}
              {weight ? <p className="text-xs text-muted-foreground">Produit pesé : détail de poids lu à la ligne {weight.line_number}.</p> : null}
              {item.corrected_at ? <p className="text-xs text-muted-foreground">Valeurs lues à l'origine conservées.</p> : null}
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Corriger cette ligne</Button>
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
  const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(",", ".")));
  const m = useMutation({
    mutationFn: () => save({ data: { itemId: item.id, raw_description: desc, merchant_reference: ref.trim() || null, quantity: num(qty), total_price: num(price) } }),
    onSuccess: () => { toast.success("Ligne corrigée."); onDone(); void qc.invalidateQueries({ queryKey: ["receipt", receiptId] }); },
    onError: () => toast.error("Correction impossible. Vérifiez les valeurs."),
  });
  const invalid = !desc.trim() || [qty, price].some((v) => v.trim() !== "" && Number.isNaN(Number(v.replace(",", "."))));
  return (
    <div className="space-y-2">
      <Input aria-label="Désignation" value={desc} onChange={(e) => setDesc(e.target.value)} />
      <Input aria-label="Référence" placeholder="Référence" value={ref} onChange={(e) => setRef(e.target.value)} />
      <div className="grid grid-cols-2 gap-2">
        <Input aria-label="Quantité" inputMode="decimal" placeholder="Quantité" value={qty} onChange={(e) => setQty(e.target.value)} />
        <Input aria-label="Prix payé" inputMode="decimal" placeholder="Prix payé" value={price} onChange={(e) => setPrice(e.target.value)} />
      </div>
      <div className="flex gap-2">
        <Button size="sm" disabled={invalid || m.isPending} onClick={() => m.mutate()}>Enregistrer</Button>
        <Button size="sm" variant="ghost" onClick={onDone}>Annuler</Button>
      </div>
    </div>
  );
}
