// Données de départ de la base V1 LOCALE : Best Buy et sa politique CA V4, les noms des autres enseignes CA V4
// (sans politique), deux comptes fictifs,
// et le fournisseur de prix simulé (local).
// Produit du SQL à relire ; ne se connecte à aucune base. Aucune donnée réelle.
import { policySchema } from "../policy-schema";
import { PRICE_TEST_BUDGET_CENTS, PRICE_TEST_MAX_PRODUCTS } from "./price-provider";
import { SIMULATED_PRICE_PROVIDER } from "./simulated-price-provider";

export const LOCAL_MERCHANT = {
  name: "Best Buy",
  aliases: ["BEST BUY", "BESTBUY", "BEST BUY CANADA", "BEST BUY CANADA LTD", "BESTBUY.CA"],
};
export const LOCAL_POLICY_ID = "DPL-CA-BESTBUY";
/** Marque FICTIVE du Price Protect simulé (0009). Aucun vrai nom de marque dans le dépôt. */
export const DEMO_BRAND = {
  name: "Marque Test",
  logoPath: "/brands/marque-test.svg",
  accentColor: "#0F766E",
};
/** Offre de démonstration : 10 $ de baisse → 8 $ en carte cadeau de l'enseigne, ou 10 $ de coupon (8 $ + 2 $ de bonus). */
export const DEMO_PROTECT_OFFER = {
  windowDays: 14,
  dropCents: 1000,
  giftCardCents: 800,
  couponCents: 1000,
  couponValidDays: 30,
  budgetCents: 5000,
  /** Ligne du ticket fictif visée (SKU inventé, préfixe 9900). */
  product: { sku: "99000002", label: "CASQUE SANS FIL DEMO" },
};
/** Comptes fictifs, base locale seulement. Mot de passe de démonstration, jamais un vrai. */
export const LOCAL_DEMO_PASSWORD = "demo-dealscan-local";
export const LOCAL_ACCOUNTS = [
  {
    id: "d0000000-0000-4000-8000-0000000000f1",
    email: "demo.fr@example.test",
    language: "fr",
    ocr: true,
  },
  {
    id: "d0000000-0000-4000-8000-0000000000e1",
    email: "demo.en@example.test",
    language: "en",
    ocr: false,
  },
] as const;

export class LocalSeedError extends Error {}

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

export function buildLocalSeedSql(library: unknown): string {
  const lib = library as { library_version?: unknown; policies?: unknown };
  if (!lib || !Array.isArray(lib.policies)) throw new LocalSeedError("bibliothèque illisible");
  const raw = (lib.policies as { id?: unknown }[]).filter((p) => p?.id === LOCAL_POLICY_ID);
  if (raw.length !== 1) throw new LocalSeedError(`${LOCAL_POLICY_ID} absente ou en double`);
  const parsed = policySchema.safeParse(raw[0]);
  if (!parsed.success) throw new LocalSeedError(`${LOCAL_POLICY_ID} invalide`);
  const policy = parsed.data;
  if (policy.merchant !== LOCAL_MERCHANT.name || policy.country !== "CA")
    throw new LocalSeedError("politique d'une autre enseigne");
  if (policy.policy_status !== "confirmed_scope")
    throw new LocalSeedError("politique non confirmée");
  // Jamais d'admissibilité automatique, quel que soit le fichier.
  const data = JSON.stringify({ ...policy, automatic_eligibility_enabled: false });
  const version = typeof lib.library_version === "string" ? lib.library_version : "inconnue";

  const users = LOCAL_ACCOUNTS.map((a) => {
    const meta = JSON.stringify({
      privacy_accepted: true,
      ocr_transfer_accepted: a.ocr,
      language: a.language,
    });
    const identity = JSON.stringify({ sub: a.id, email: a.email, email_verified: true });
    return `INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES (${lit(a.id)}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${lit(a.email)},
  extensions.crypt(${lit(LOCAL_DEMO_PASSWORD)}, extensions.gen_salt('bf')), now(), now(), now(),
  '{"provider":"email","providers":["email"]}', ${lit(meta)}, '', '', '', '');
INSERT INTO auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
VALUES (gen_random_uuid(), ${lit(a.id)}, ${lit(a.id)}, 'email', ${lit(identity)}, now(), now(), now());`;
  }).join("\n");

  // Les autres enseignes de CA V4 : NOM seulement (reconnaissance du ticket), aucune politique chargée ici.
  const others = [
    ...new Set(
      (lib.policies as { merchant?: unknown }[])
        .map((p) => p?.merchant)
        .filter(
          (m): m is string => typeof m === "string" && m.length > 0 && m !== LOCAL_MERCHANT.name,
        ),
    ),
  ];
  const otherMerchants = others.length
    ? `INSERT INTO public.merchants (name) VALUES ${others.map((m) => `(${lit(m)})`).join(", ")};`
    : "";
  const o = DEMO_PROTECT_OFFER;
  return `-- DealScan V1 — données de départ LOCALES (généré par scripts/v1/build-local-seed.ts). Base jetable uniquement.
BEGIN;
DO $$
BEGIN
  IF to_regprocedure('public.v1_answer_reminder(uuid,uuid,text)') IS NULL OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'v1_declare_refund' AND prosrc LIKE '%0008 : preuve facultative%') OR to_regprocedure('public.v1_choose_protect(uuid,uuid,text)') IS NULL OR to_regprocedure('public.v1_correct_receipt_check(uuid,uuid,jsonb)') IS NULL THEN RAISE EXCEPTION 'DealScan V1 : appliquer d''abord 0001 à 0010.'; END IF;
  IF EXISTS (SELECT 1 FROM public.merchants) THEN RAISE EXCEPTION 'DealScan V1 : données de départ déjà chargées.'; END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE email NOT LIKE '%@example.test') THEN
    RAISE EXCEPTION 'DealScan V1 : la base contient des comptes réels, refus.';
  END IF;
END $$;
INSERT INTO public.merchants (name, aliases) VALUES (${lit(LOCAL_MERCHANT.name)}, ARRAY[${LOCAL_MERCHANT.aliases.map(lit).join(", ")}]);
${otherMerchants}
INSERT INTO public.policies (external_id, merchant_id, library_version, policy_status, data)
  SELECT ${lit(policy.id)}, id, ${lit(version)}, ${lit(policy.policy_status)}, ${lit(data)}::jsonb FROM public.merchants WHERE name = ${lit(LOCAL_MERCHANT.name)};
${users}
-- Fournisseur de prix SIMULÉ (aucun réseau, aucune facture) : ouvert seulement dans cette base locale.
-- Le vrai fournisseur (apify_bestbuy_ca) reste fermé (enabled = false).
INSERT INTO public.price_provider_budget (provider, enabled, cap_cents, max_products)
  VALUES (${lit(SIMULATED_PRICE_PROVIDER)}, true, ${PRICE_TEST_BUDGET_CENTS}, ${PRICE_TEST_MAX_PRODUCTS});
-- Price Protect SIMULÉ (0009) : marque fictive « Marque Test », une offre sur une ligne du ticket fictif.
INSERT INTO public.brands (name, logo_path, accent_color, is_demo)
  VALUES (${lit(DEMO_BRAND.name)}, ${lit(DEMO_BRAND.logoPath)}, ${lit(DEMO_BRAND.accentColor)}, true);
INSERT INTO public.protection_offers (brand_id, merchant_id, window_days, drop_cents, gift_card_cents, coupon_cents,
    coupon_valid_days, budget_cents)
  SELECT b.id, m.id, ${o.windowDays}, ${o.dropCents}, ${o.giftCardCents}, ${o.couponCents}, ${o.couponValidDays}, ${o.budgetCents}
  FROM public.brands b, public.merchants m WHERE b.name = ${lit(DEMO_BRAND.name)} AND m.name = ${lit(LOCAL_MERCHANT.name)};
INSERT INTO public.protection_offer_products (offer_id, sku, label)
  SELECT id, ${lit(o.product.sku)}, ${lit(o.product.label)} FROM public.protection_offers;
COMMIT;
`;
}
