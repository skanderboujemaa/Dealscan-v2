// Fonctions serveur V1 du profil : statut de membre du magasin (oui / non / inconnu).
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireV1Consent } from "./consent-middleware";
import { dataModel } from "./app-mode";
import { boolToMember, MEMBER_CHOICES } from "./profile-v1";
import type { V1Db } from "./receipts-v1.server";

function requireV1() {
  if (dataModel(process.env) !== "v1") throw new Error("v1_disabled");
}

/** Lecture sous RLS : le client ne lit que son profil. */
export const getMyMemberStatusV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .handler(async ({ context }) => {
    requireV1();
    const { data, error } = await (context.supabase as unknown as V1Db)
      .from("profiles")
      .select("is_member")
      .eq("id", context.userId)
      .maybeSingle();
    if (error) throw new Error("profile_unreadable");
    return { member: boolToMember((data as { is_member: boolean | null } | null)?.is_member) };
  });

export const setMyMemberStatusV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) => z.object({ member: z.enum(MEMBER_CHOICES) }).parse(d))
  .handler(async ({ data, context }) => {
    requireV1();
    const admin = (await import("@/integrations/supabase/client.server"))
      .supabaseAdmin as unknown as V1Db;
    const { applyMemberStatus } = await import("./profile-v1.server");
    return applyMemberStatus(admin, context.userId, data.member);
  });

export const PROVINCES = [
  "AB",
  "BC",
  "MB",
  "NB",
  "NL",
  "NS",
  "NT",
  "NU",
  "ON",
  "PE",
  "QC",
  "SK",
  "YT",
] as const;

/** Réglages du profil V1 (lecture sous RLS). */
export const getMyProfileV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .handler(async ({ context }) => {
    requireV1();
    const { data, error } = await (context.supabase as unknown as V1Db)
      .from("profiles")
      .select("region,notifications_enabled")
      .eq("id", context.userId)
      .maybeSingle();
    if (error) throw new Error("profile_unreadable");
    const row = data as { region: string | null; notifications_enabled: boolean } | null;
    return {
      region: row?.region ?? null,
      notificationsEnabled: row?.notifications_enabled ?? true,
    };
  });

/** Écriture par le serveur, valeurs vérifiées (province du Canada, oui / non). */
export const updateMyProfileV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) =>
    z
      .object({
        region: z.enum(PROVINCES).optional(),
        notificationsEnabled: z.boolean().optional(),
      })
      .refine((v) => v.region !== undefined || v.notificationsEnabled !== undefined)
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    requireV1();
    const admin = (await import("@/integrations/supabase/client.server"))
      .supabaseAdmin as unknown as V1Db;
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (data.region !== undefined) patch["region"] = data.region;
    if (data.notificationsEnabled !== undefined)
      patch["notifications_enabled"] = data.notificationsEnabled;
    const { error } = await admin.from("profiles").update(patch).eq("id", context.userId);
    if (error) throw new Error("profile_not_saved");
    return { status: "saved" as const };
  });
