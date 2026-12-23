// Price Protect SIMULÉ (V1) : types et règles d'affichage partagés. Une marque finance une baisse de prix ; la
// cliente choisit une seule fois entre une carte cadeau de l'enseigne et un coupon de la marque. DealScan ne détient
// jamais d'argent : il remet un code FICTIF. Aucun hasard dans le parcours.

export const PROTECT_CHOICES = ["gift_card", "coupon"] as const;
export type ProtectChoice = (typeof PROTECT_CHOICES)[number];
export const REWARD_STATUSES = ["available", "used", "expired"] as const;
export type RewardStatus = (typeof REWARD_STATUSES)[number];

export type SimulateProtectStatus =
  | "created"
  | "already"
  | "not_covered"
  | "outside_window"
  | "budget_exhausted"
  | "unknown_item"
  | "simulation_disabled"
  | "invalid";

export type ProtectBrand = {
  name: string;
  logoPath: string | null;
  accentColor: string;
  isDemo: boolean;
};

export type ProtectReward = {
  id: string;
  kind: ProtectChoice;
  valueCents: number;
  code: string;
  status: RewardStatus;
  expiresOn: string | null;
  usedAt: string | null;
};

export type ProtectEvent = {
  id: string;
  brand: ProtectBrand;
  productLabel: string;
  products: string[];
  dropCents: number;
  giftCardCents: number;
  couponCents: number;
  couponValidDays: number;
  dropOn: string;
  choice: ProtectChoice | null;
  reward: ProtectReward | null;
};

/** Bonus du coupon par rapport à la carte cadeau (ex. 10 $ = 8 $ + 2 $). */
export const couponBonusCents = (e: Pick<ProtectEvent, "couponCents" | "giftCardCents">) =>
  Math.max(0, e.couponCents - e.giftCardCents);

/** Mention obligatoire sur chaque coupon et chaque écran du code. */
export const FICTIVE_CODE = /^FICTIF-[CG]-[0-9]{8}$/;

const HEX = /^#[0-9a-fA-F]{6}$/;
const LOGO = /^\/brands\/[a-z0-9-]{1,60}\.(svg|png|jpg|webp)$/;
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const cents = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);
type Obj = Record<string, unknown>;
/** Relation lue par PostgREST : objet, tableau d'un élément ou rien. */
const one = (v: unknown): Obj | null => {
  const x: unknown = Array.isArray(v) ? v[0] : v;
  return x && typeof x === "object" ? (x as Obj) : null;
};

type BrandRow = { name?: unknown; logo_path?: unknown; accent_color?: unknown; is_demo?: unknown };
export function toBrand(row: BrandRow | null): ProtectBrand | null {
  if (!row || typeof row.name !== "string" || !row.name.trim()) return null;
  return {
    name: row.name.trim().slice(0, 80),
    logoPath: typeof row.logo_path === "string" && LOGO.test(row.logo_path) ? row.logo_path : null,
    accentColor:
      typeof row.accent_color === "string" && HEX.test(row.accent_color)
        ? row.accent_color
        : "#334155",
    isDemo: row.is_demo === true,
  };
}

type RewardRow = Record<string, unknown>;
export function toReward(r: RewardRow | null): ProtectReward | null {
  if (!r || typeof r["id"] !== "string") return null;
  const kind = r["kind"];
  const status = r["status"];
  const code = r["code"];
  const value = cents(r["value_cents"]);
  if (!(PROTECT_CHOICES as readonly unknown[]).includes(kind)) return null;
  if (!(REWARD_STATUSES as readonly unknown[]).includes(status)) return null;
  if (typeof code !== "string" || !FICTIVE_CODE.test(code) || value == null) return null;
  return {
    id: r["id"],
    kind: kind as ProtectChoice,
    valueCents: value,
    code,
    status: status as RewardStatus,
    expiresOn: isDate(r["expires_on"]) ? r["expires_on"] : null,
    usedAt: typeof r["used_at"] === "string" ? r["used_at"] : null,
  };
}

/** Colonnes lues sous RLS (la cliente ne voit que ses baisses et ses coupons). */
export const PROTECT_EVENT_SELECT =
  "id,product_label,drop_cents,gift_card_cents,coupon_cents,drop_on,choice,created_at," +
  "protection_offers(coupon_valid_days,brands(name,logo_path,accent_color,is_demo),protection_offer_products(label))," +
  "protection_rewards(id,kind,value_cents,code,status,expires_on,used_at)";

export function toEvent(row: Record<string, unknown>): ProtectEvent | null {
  const offer = one(row["protection_offers"]);
  const brand = toBrand(one(offer?.["brands"]) as BrandRow | null);
  const drop = cents(row["drop_cents"]);
  const gift = cents(row["gift_card_cents"]);
  const coupon = cents(row["coupon_cents"]);
  if (
    typeof row["id"] !== "string" ||
    !brand ||
    !drop ||
    !gift ||
    !coupon ||
    !isDate(row["drop_on"])
  )
    return null;
  const choice = row["choice"];
  const products = ((offer?.["protection_offer_products"] as { label?: unknown }[] | null) ?? [])
    .map((p) => (typeof p.label === "string" ? p.label : null))
    .filter((p): p is string => !!p);
  return {
    id: row["id"],
    brand,
    productLabel: typeof row["product_label"] === "string" ? row["product_label"] : "",
    products,
    dropCents: drop,
    giftCardCents: gift,
    couponCents: coupon,
    couponValidDays: cents(offer?.["coupon_valid_days"]) ?? 0,
    dropOn: row["drop_on"],
    choice: (PROTECT_CHOICES as readonly unknown[]).includes(choice)
      ? (choice as ProtectChoice)
      : null,
    reward: toReward(one(row["protection_rewards"])),
  };
}

/** Bannière locale (dossier public/brands-local, non versionné) : nom de fichier → nom affiché. */
export const LOCAL_BRAND_FILE = /^[^./\\][^/\\]{0,80}\.(png|jpe?g|webp|svg)$/i;
export function localBrandName(file: string): string | null {
  if (!LOCAL_BRAND_FILE.test(file)) return null;
  const name = file
    .replace(/\.[^.]+$/, "")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return name ? name.slice(0, 60) : null;
}
/** Premier fichier valide par ordre alphabétique (choix fixe, aucun tirage). */
export function pickLocalBrand(files: string[]): { file: string; name: string } | null {
  for (const file of [...files].sort((a, b) => a.localeCompare(b, "en"))) {
    const name = localBrandName(file);
    if (name) return { file, name };
  }
  return null;
}

// Copie locale des coupons (navigateur) : l'écran du code s'ouvre et reste affiché sans connexion.
export const REWARD_CACHE_PREFIX = "dealscan_v1_rewards:";
export type CachedReward = ProtectReward & {
  brandName: string;
  accentColor: string;
  products: string[];
};
