// Fonctions serveur V1 du profil : statut de membre du magasin (oui / non / inconnu).
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { dataModel } from "./app-mode";
import { boolToMember, MEMBER_CHOICES } from "./profile-v1";
import type { V1Db } from "./receipts-v1.server";

function requireV1() {
  if (dataModel(process.env) !== "v1") throw new Error("v1_disabled");
}

/** Lecture sous RLS : le client ne lit que son profil. */
export const getMyMemberStatusV1 = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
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
  .middleware([requireSupabaseAuth])
  .validator((d) => z.object({ member: z.enum(MEMBER_CHOICES) }).parse(d))
  .handler(async ({ data, context }) => {
    requireV1();
    const admin = (await import("@/integrations/supabase/client.server"))
      .supabaseAdmin as unknown as V1Db;
    const { applyMemberStatus } = await import("./profile-v1.server");
    return applyMemberStatus(admin, context.userId, data.member);
  });
