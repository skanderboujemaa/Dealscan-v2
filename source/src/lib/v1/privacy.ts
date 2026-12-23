// Loi 25 — règles pures de la V1 (aucun accès réseau ni base).

export type PrivacyOfficer = { name: string; email: string };

/** Responsable de la protection des renseignements personnels, lu dans l'environnement serveur.
 * Rien de personnel dans le code : null tant que les deux variables ne sont pas remplies. */
export function privacyOfficer(env: Record<string, string | undefined>): PrivacyOfficer | null {
  const name = env["DEALSCAN_PRIVACY_OFFICER_NAME"]?.trim() ?? "";
  const email = env["DEALSCAN_PRIVACY_OFFICER_EMAIL"]?.trim() ?? "";
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return { name, email };
}

/** Consentements transmis à l'inscription (métadonnées du compte). L'heure est fixée par la base, pas ici. */
export type SignupConsent = {
  privacy_accepted: true;
  ocr_transfer_accepted: boolean;
  language: "fr" | "en";
};

export function signupConsent(
  privacyAccepted: boolean,
  ocrTransferAccepted: boolean,
  language: "fr" | "en",
): SignupConsent {
  if (!privacyAccepted) throw new Error("privacy_consent_required");
  return { privacy_accepted: true, ocr_transfer_accepted: ocrTransferAccepted, language };
}

/** Date jusqu'à laquelle un ticket est gardé : la date limite d'ajustement la plus tardive de ses lignes,
 * sinon 30 jours après l'envoi. Même règle que la fonction SQL v1_receipt_delete_after (base = source de vérité). */
export const UNKNOWN_DEADLINE_RETENTION_DAYS = 30;
export function receiptDeleteAfter(
  deadlines: readonly (string | null)[],
  uploadedOn: string,
): string {
  const known = deadlines.filter((d): d is string => !!d).sort();
  if (known.length) return known[known.length - 1]!;
  const d = new Date(`${uploadedOn}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + UNKNOWN_DEADLINE_RETENTION_DAYS);
  return d.toISOString().slice(0, 10);
}

/** Marque posée par la page de connexion quand le client a coché la politique avant de partir vers Google.
 * Au retour, l'écran de consentement V1 l'utilise pour enregistrer cet accord (heure du serveur), puis l'efface. */
export const GOOGLE_CONSENT_KEY = "dealscan_google_privacy_consent";
