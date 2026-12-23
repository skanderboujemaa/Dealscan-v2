// Statut de membre du magasin : oui / non / inconnu (null). Inconnu = délai membre « à confirmer ».
export const MEMBER_CHOICES = ["yes", "no", "unknown"] as const;
export type MemberChoice = (typeof MEMBER_CHOICES)[number];
export const memberToBool = (c: MemberChoice): boolean | null =>
  c === "yes" ? true : c === "no" ? false : null;
export const boolToMember = (v: boolean | null | undefined): MemberChoice =>
  v === true ? "yes" : v === false ? "no" : "unknown";
