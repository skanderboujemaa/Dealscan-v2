// Notifications V1 : la base ne stocke que des codes et des paramètres ; l'app traduit (FR/EN).
// Toute valeur inattendue est ignorée (jamais affichée telle quelle).
import { hasMessage } from "../i18n";
import type { MessageKey } from "@/locales/fr";

export const V1_NOTIFICATION_KINDS = [
  "opportunity",
  "price_check_reminder",
  "deadline_soon",
  "receipt_read",
] as const;
export type V1NotificationKind = (typeof V1_NOTIFICATION_KINDS)[number];
const KNOWN_SOURCES = ["online_price_observed"] as const;

export type V1Notification = {
  id: string;
  kind: V1NotificationKind;
  potentialCents: number | null;
  source: (typeof KNOWN_SOURCES)[number] | null;
  receiptId: string | null;
  item: string | null;
  read: boolean;
  createdAt: string;
};

/** Colonnes lues (sous RLS) : la ligne du ticket sert seulement au texte et au lien. */
export const V1_NOTIFICATION_SELECT =
  "id,kind,params,receipt_id,read_at,created_at,watches(receipt_items(receipt_id,raw_description))";

type Row = {
  id: string;
  kind: string;
  params: unknown;
  receipt_id: string | null;
  read_at: string | null;
  created_at: string;
  watches?: { receipt_items?: { receipt_id?: string; raw_description?: string } | null } | null;
};

export function toV1Notification(row: Row): V1Notification | null {
  if (!(V1_NOTIFICATION_KINDS as readonly string[]).includes(row.kind)) return null;
  const p = (row.params && typeof row.params === "object" ? row.params : {}) as Record<
    string,
    unknown
  >;
  const cents = p["potentialCents"];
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
    item: typeof item?.raw_description === "string" ? item.raw_description.slice(0, 120) : null,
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
  return { title: `v1.notif.${n.kind}.title`, body: `v1.notif.${n.kind}.body` };
}

/** Raisons d'une opportunité à afficher : codes connus seulement (jamais un code brut) ;
 * « à confirmer en magasin » est déjà affiché à part. */
export const visibleReasons = (reasons: readonly string[]): MessageKey[] =>
  reasons
    .filter((r) => r !== "online_price_to_confirm_in_store")
    .map((r) => `reason.${r}`)
    .filter((k): k is MessageKey => hasMessage(k));
