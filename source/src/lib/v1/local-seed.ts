// Données de départ de la base V1 LOCALE : Best Buy, sa politique CA V4, deux comptes fictifs,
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

  return `-- DealScan V1 — données de départ LOCALES (généré par scripts/v1/build-local-seed.ts). Base jetable uniquement.
BEGIN;
DO $$
BEGIN
  IF to_regprocedure('public.v1_answer_reminder(uuid,uuid,text)') IS NULL OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'v1_declare_refund' AND prosrc LIKE '%0008 : preuve facultative%') THEN RAISE EXCEPTION 'DealScan V1 : appliquer d''abord 0001 à 0008.'; END IF;
  IF EXISTS (SELECT 1 FROM public.merchants) THEN RAISE EXCEPTION 'DealScan V1 : données de départ déjà chargées.'; END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE email NOT LIKE '%@example.test') THEN
    RAISE EXCEPTION 'DealScan V1 : la base contient des comptes réels, refus.';
  END IF;
END $$;
INSERT INTO public.merchants (name, aliases) VALUES (${lit(LOCAL_MERCHANT.name)}, ARRAY[${LOCAL_MERCHANT.aliases.map(lit).join(", ")}]);
INSERT INTO public.policies (external_id, merchant_id, library_version, policy_status, data)
  SELECT ${lit(policy.id)}, id, ${lit(version)}, ${lit(policy.policy_status)}, ${lit(data)}::jsonb FROM public.merchants WHERE name = ${lit(LOCAL_MERCHANT.name)};
${users}
-- Fournisseur de prix SIMULÉ (aucun réseau, aucune facture) : ouvert seulement dans cette base locale.
-- Le vrai fournisseur (apify_bestbuy_ca) reste fermé (enabled = false).
INSERT INTO public.price_provider_budget (provider, enabled, cap_cents, max_products)
  VALUES (${lit(SIMULATED_PRICE_PROVIDER)}, true, ${PRICE_TEST_BUDGET_CENTS}, ${PRICE_TEST_MAX_PRODUCTS});
COMMIT;
`;
}
