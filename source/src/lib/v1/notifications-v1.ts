// Notifications V1 : la base ne stocke que des codes et des paramètres ; l'app traduit (FR/EN).
// Toute valeur inattendue est ignorée (jamais affichée telle quelle).
import { hasMessage } from "../i18n";
import type { MessageKey } from "@/locales/fr";

export const V1_NOTIFICATION_KINDS = [
  "opportunity",
  "price_check_reminder",
  "deadline_soon",
  "receipt_read",
  "refund_reminder",
  "price_protect",
  // Phase 8 : « un ticket est à corriger » (admin) ; « ticket prêt » (utilisateur, neutre).
  "admin_review",
  "receipt_ready",
] as const;
export type V1NotificationKind = (typeof V1_NOTIFICATION_KINDS)[number];
const KNOWN_SOURCES = ["online_price_observed"] as const;

export type V1Notification = {
  id: string;
  kind: V1NotificationKind;
  potentialCents: number | null;
  source: (typeof KNOWN_SOURCES)[number] | null;
  receiptId: string | null;
  opportunityId: string | null;
  item: string | null;
  /** Price Protect simulé : baisse à choisir et marque qui la finance. */
  protectEventId: string | null;
  brand: { name: string; isDemo: boolean } | null;
  /** « Ticket prêt » : nombre d'articles surveillés (jamais un montant). */
  watched: number | null;
  read: boolean;
  createdAt: string;
};

/** Colonnes lues (sous RLS) : la ligne du ticket sert seulement au texte et au lien. */
export const V1_NOTIFICATION_SELECT =
  "id,kind,params,receipt_id,opportunity_id,protection_event_id,read_at,created_at,watches(receipt_items(receipt_id,raw_description))," +
  "protection_events(protection_offers(brands(name,is_demo)))";

type Row = {
  id: string;
  kind: string;
  params: unknown;
  receipt_id: string | null;
  opportunity_id?: string | null;
  read_at: string | null;
  created_at: string;
  watches?: { receipt_items?: { receipt_id?: string; raw_description?: string } | null } | null;
  protection_event_id?: string | null;
  protection_events?: unknown;
};

function protectBrand(v: unknown): { name: string; isDemo: boolean } | null {
  const pick = (x: unknown): Record<string, unknown> | null => {
    const y: unknown = Array.isArray(x) ? x[0] : x;
    return y && typeof y === "object" ? (y as Record<string, unknown>) : null;
  };
  const b = pick(pick(pick(v)?.["protection_offers"])?.["brands"]);
  const name = b?.["name"];
  return typeof name === "string" && name.trim()
    ? { name: name.trim().slice(0, 80), isDemo: b?.["is_demo"] === true }
    : null;
}

export function toV1Notification(row: Row): V1Notification | null {
  if (!(V1_NOTIFICATION_KINDS as readonly string[]).includes(row.kind)) return null;
  const p = (row.params && typeof row.params === "object" ? row.params : {}) as Record<
    string,
    unknown
  >;
  const cents =
    row.kind === "price_protect"
      ? p["dropCents"]
      : row.kind === "receipt_ready"
        ? null
        : p["potentialCents"];
  const watched = p["watched"];
  const source = p["source"];
  const item = row.watches?.receipt_items ?? null;
  return {
    id: row.id,
    kind: row.kind as V1NotificationKind,
    potentialCents:
      typeof cents === "number" && Number.isInteger(cents) && cents >= 0 ? cents : null,
    source: (KNOWN_SOURCES as readonly unknown[]).includes(source)
      ? (source as V1Notification["source"])
      : null,
    receiptId: row.receipt_id ?? item?.receipt_id ?? null,
    opportunityId: row.opportunity_id ?? null,
    item: typeof item?.raw_description === "string" ? item.raw_description.slice(0, 120) : null,
    protectEventId: row.kind === "price_protect" ? (row.protection_event_id ?? null) : null,
    brand: row.kind === "price_protect" ? protectBrand(row.protection_events) : null,
    watched:
      row.kind === "receipt_ready" &&
      typeof watched === "number" &&
      Number.isInteger(watched) &&
      watched > 0
        ? watched
        : null,
    read: row.read_at != null,
    createdAt: row.created_at,
  };
}

/** Clés de traduction du titre et du texte. Une opportunité dit toujours « à confirmer en magasin ». */
export function notificationKeys(n: V1Notification): { title: MessageKey; body: MessageKey } {
  if (n.kind === "opportunity")
    return {
      title: "v1.notif.opportunity.title",
      body:
        n.potentialCents != null && n.item
          ? "v1.notif.opportunity.body"
          : "v1.notif.opportunity.bodyShort",
    };
  if (n.kind === "price_protect")
    return { title: "v1.notif.price_protect.title", body: "v1.notif.price_protect.body" };
  if (n.kind === "refund_reminder")
    return {
      title: "v1.notif.refund_reminder.title",
      body: n.item ? "v1.notif.refund_reminder.body" : "v1.notif.refund_reminder.bodyShort",
    };
  return { title: `v1.notif.${n.kind}.title`, body: `v1.notif.${n.kind}.body` };
}

/** Raisons d'une opportunité à afficher : codes connus seulement (jamais un code brut) ;
 * « à confirmer en magasin » est déjà affiché à part. */
export const visibleReasons = (reasons: readonly string[]): MessageKey[] =>
  reasons
    .filter((r) => r !== "online_price_to_confirm_in_store")
    // Texte court propre à la V1 (aucune saisie demandée) ; l'ancien moteur garde le sien.
    .map((r) => (r === "prior_refunds_unknown" ? "v1.reason.prior_refunds_short" : `reason.${r}`))
    .filter((k): k is MessageKey => hasMessage(k));
