// Statut de membre (serveur) : enregistré une fois dans le profil, puis délais des surveillances actives recalculés
// avec la politique CA V4 de chaque achat. Le navigateur n'envoie que oui / non / inconnu.
import { policySchema } from "../policy-schema";
import { watchWindow } from "./receipt-v1";
import type { V1Db } from "./receipts-v1.server";
import { memberToBool, type MemberChoice } from "./profile-v1";

type WatchRow = {
  id: string;
  purchase_date: string;
  deadline: string | null;
  policies: { data: unknown } | null;
};

export async function applyMemberStatus(admin: V1Db, userId: string, choice: MemberChoice) {
  const member = memberToBool(choice);
  const { error } = await admin
    .from("profiles")
    .update({ is_member: member, updated_at: new Date().toISOString() })
    .eq("id", userId);
  if (error) throw new Error("profile_not_saved");
  const { data, error: wErr } = await admin
    .from("watches")
    .select("id,purchase_date,deadline,policies(data)")
    .eq("user_id", userId)
    .eq("status", "active")
    .limit(1000);
  if (wErr) throw new Error("watches_unreadable");
  let updated = 0;
  for (const w of (data ?? []) as unknown as WatchRow[]) {
    const policy = policySchema.safeParse(w.policies?.data);
    if (!policy.success) continue; // politique inconnue : on ne touche à rien
    const next = watchWindow(policy.data, w.purchase_date, member).deadline;
    if (!next || next === w.deadline) continue;
    const { error: uErr } = await admin.from("watches").update({ deadline: next }).eq("id", w.id);
    if (uErr) throw new Error("watch_not_updated");
    updated++;
  }
  await admin.from("audit_log").insert({
    actor_id: userId,
    action: "profile.member_status",
    entity: "profile",
    entity_id: userId,
    details: { member: choice, watches_updated: updated },
  });
  return { member: choice, watchesUpdated: updated };
}
