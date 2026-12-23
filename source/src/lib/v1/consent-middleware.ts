// Garde de consentement des fonctions serveur V1 : authentification, puis consentement enregistré en base.
import { createMiddleware } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { CONSENT_REQUIRED, hasPrivacyConsent } from "./consent-v1.server";
import type { V1Db } from "./receipts-v1.server";

export const requireV1Consent = createMiddleware({ type: "function" })
  .middleware([requireSupabaseAuth])
  .server(async ({ next, context }) => {
    if (!(await hasPrivacyConsent(context.supabase as unknown as V1Db, context.userId)))
      throw new Error(CONSENT_REQUIRED);
    return next();
  });
