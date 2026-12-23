// Consentement à la politique de confidentialité (V1). Un compte sans consentement enregistré ne peut rien faire
// d'autre que lire la politique, l'accepter, exporter ou supprimer son compte. L'heure vient du serveur.
import type { V1Db } from "./receipts-v1.server";

export const CONSENT_REQUIRED = "consent_required";

type ProfileRow = { privacy_accepted_at: string | null } | null;

/** Lecture sous RLS (le client ne voit que son profil). Profil absent = pas de consentement. */
export async function hasPrivacyConsent(db: V1Db, userId: string): Promise<boolean> {
  const { data, error } = await db
    .from("profiles")
    .select("privacy_accepted_at")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error("profile_unreadable");
  return !!(data as ProfileRow)?.privacy_accepted_at;
}

/** Enregistre le consentement donné par le client (une fois ; un consentement déjà donné n'est pas réécrit). */
export async function acceptPrivacy(admin: V1Db, userId: string, now = new Date()) {
  const { data, error } = await admin
    .from("profiles")
    .update({ privacy_accepted_at: now.toISOString(), updated_at: now.toISOString() })
    .eq("id", userId)
    .is("privacy_accepted_at", null)
    .select("id");
  if (error) throw new Error("consent_not_saved");
  const saved = Array.isArray(data) && data.length > 0;
  if (saved)
    await admin.from("audit_log").insert({
      actor_id: userId,
      action: "privacy.accepted",
      entity: "profile",
      entity_id: userId,
      details: { source: "consent_screen" },
    });
  return { status: saved ? ("accepted" as const) : ("already" as const) };
}
