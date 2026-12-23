import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { dataModel } from "./app-mode";
import { privacyOfficer } from "./privacy";
import type { V1Admin } from "./privacy.server";
import type { V1Db } from "./receipts-v1.server";

/** Coordonnées publiques du responsable (variables serveur) ; null tant qu'elles ne sont pas remplies. */
export const getPrivacyOfficer = createServerFn({ method: "GET" }).handler(async () =>
  privacyOfficer(process.env),
);

// Fonctions V1 accessibles sans consentement enregistré : le lire, l'accepter, exporter ou supprimer son compte.
// (Toutes les autres fonctions V1 passent par requireV1Consent.)
const v1Admin = async () =>
  (await import("@/integrations/supabase/client.server")).supabaseAdmin as unknown;

function requireV1() {
  if (dataModel(process.env) !== "v1") throw new Error("v1_disabled");
}

export const getMyConsentV1 = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    requireV1();
    const { hasPrivacyConsent } = await import("./consent-v1.server");
    return {
      privacyAccepted: await hasPrivacyConsent(context.supabase as unknown as V1Db, context.userId),
    };
  });

export const acceptPrivacyV1 = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    requireV1();
    const { acceptPrivacy } = await import("./consent-v1.server");
    return acceptPrivacy((await v1Admin()) as V1Db, context.userId);
  });

/** Export complet (Loi 25), calculé par la base (v1_export_user). */
export const exportMyDataV1 = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    requireV1();
    const { exportUserData } = await import("./privacy.server");
    const data = await exportUserData((await v1Admin()) as V1Admin, context.userId);
    return JSON.stringify({ exported_at: new Date().toISOString(), ...data }, null, 2);
  });

/** Suppression du compte : la base d'abord (cascade + file d'effacement), puis les fichiers (tickets, preuves). */
export const deleteMyAccountV1 = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    requireV1();
    const { deleteAccount } = await import("./privacy.server");
    return deleteAccount((await v1Admin()) as V1Admin, context.userId);
  });
