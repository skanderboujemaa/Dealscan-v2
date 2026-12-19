/**
 * DealScan UI translations (Canada: fr-CA / en-CA, CAD).
 * Pure module: no React, no DOM, no server API, so it is safe on both sides and easy to test.
 * Every English key must exist in French and vice versa (enforced by the type of `en`).
 * Server decisions, amounts and statuses are never translated here: only their display labels.
 */

export const LOCALES = ["fr", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "fr";
export const LOCALE_COOKIE = "dealscan_locale";
/** One year. */
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export const LOCALE_NAMES: Record<Locale, string> = { fr: "Français", en: "English" };

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** BCP 47 tag used for Intl formatting (always Canadian). */
export function intlLocale(locale: Locale): "fr-CA" | "en-CA" {
  return locale === "en" ? "en-CA" : "fr-CA";
}

/** Reads the locale cookie from a raw Cookie header / document.cookie string. */
export function localeFromCookieHeader(cookieHeader: string | null | undefined): Locale | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === LOCALE_COOKIE) {
      const value = decodeURIComponent(rest.join("="));
      return isLocale(value) ? value : null;
    }
  }
  return null;
}

/**
 * Picks the first supported language of an Accept-Language header (or navigator.languages),
 * honouring q-weights. Unsupported or missing ⇒ null.
 */
export function localeFromAcceptLanguage(
  header: string | readonly string[] | null | undefined,
): Locale | null {
  if (!header) return null;
  const entries = (typeof header === "string" ? header.split(",") : [...header])
    .map((raw, index) => {
      const [tag = "", ...params] = raw.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const weight = q ? Number(q.slice(2)) : 1;
      return {
        lang: tag.toLowerCase().split("-")[0] ?? "",
        weight: Number.isFinite(weight) ? weight : 0,
        index,
      };
    })
    .filter((e) => e.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index);
  for (const e of entries) if (isLocale(e.lang)) return e.lang;
  return null;
}

/** Explicit choice (cookie) wins, then the browser language, then French. */
export function resolveLocale(
  cookieHeader: string | null | undefined,
  acceptLanguage: string | readonly string[] | null | undefined,
): Locale {
  return (
    localeFromCookieHeader(cookieHeader) ??
    localeFromAcceptLanguage(acceptLanguage) ??
    DEFAULT_LOCALE
  );
}

export function localeCookie(locale: Locale): string {
  return `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=${LOCALE_COOKIE_MAX_AGE}; SameSite=Lax`;
}

const fr = {
  "app.tagline": "Un ticket scanné, des dollars à la clé.",
  "app.description":
    "DealScan surveille les prix après vos achats et vous aide à récupérer la différence.",
  "app.titleSuffix": "DealScan",

  "nav.main": "Navigation principale",
  "nav.home": "Accueil",
  "nav.scanner": "Scanner",
  "nav.tickets": "Mes tickets",
  "nav.wallet": "Wallet",
  "nav.policies": "Politiques",
  "nav.notifications": "Notifications",
  "nav.notificationsUnread.one": "Notifications ({n} nouvelle)",
  "nav.notificationsUnread.other": "Notifications ({n} nouvelles)",
  "nav.profile": "Profil et paramètres",

  "common.unknown": "Inconnu",
  "common.cancel": "Annuler",
  "common.save": "Enregistrer",
  "common.saving": "Enregistrement…",
  "common.edit": "Modifier",
  "common.delete": "Supprimer",
  "common.error": "Une erreur est survenue.",
  "common.comingSoon": "Bientôt disponible",
  "common.goHome": "Retour à l'accueil",
  "common.retry": "Réessayer",

  "error.notFoundTitle": "Page introuvable",
  "error.notFoundText": "La page demandée n'existe pas ou a été déplacée.",
  "error.loadTitle": "Cette page n'a pas pu se charger",
  "error.loadText": "Un problème est survenu de notre côté. Réessayez ou revenez à l'accueil.",

  "scanner.metaTitle": "Scanner un ticket",
  "scanner.metaDescription":
    "Scannez votre ticket de caisse et DealScan surveille les baisses de prix pour vous.",
  "scanner.headline": "Un ticket scanné,",
  "scanner.headlineAccent": "des dollars à la clé.",
  "scanner.lead":
    "Nous surveillons les prix après votre achat et vous aidons à récupérer la différence.",
  "scanner.cta": "Scanner un ticket",
  "scanner.featureWatch": "Baisses de prix surveillées",
  "scanner.featurePolicies": "Politiques vérifiées",
  "scanner.featureRefunds": "Remboursements suivis",

  "scan.titleChoose": "Scanner un ticket",
  "scan.titlePreview": "Vérifiez votre ticket",
  "scan.descChoose": "Choisissez comment ajouter votre ticket.",
  "scan.descPreview": "Assurez-vous que le ticket est entier et lisible.",
  "scan.photo": "Prendre une photo",
  "scan.photoText": "Utilisez l'appareil photo de votre téléphone",
  "scan.upload": "Télécharger un ticket",
  "scan.uploadText": "JPEG, PNG, HEIC ou PDF, jusqu'à 15 Mo",
  "scan.email": "Importer par email",
  "scan.previewAlt": "Aperçu du ticket",
  "scan.pdf": "PDF : {name}",
  "scan.restart": "Recommencer",
  "scan.confirm": "Confirmer",
  "scan.duplicate": "Ce ticket est déjà enregistré.",
  "scan.uploadFailed": "Échec de l'envoi du fichier.",
  "scan.received": "Ticket reçu. Son analyse automatique est lancée.",
  "file.unsupported": "Format non pris en charge. Utilisez JPEG, PNG, HEIC ou PDF.",
  "file.empty": "Le fichier est vide.",
  "file.tooLarge": "Le fichier dépasse 15 Mo.",
  "file.notFound": "Fichier introuvable.",
  "file.sizeMismatch": "La taille du fichier reçu ne correspond pas.",
  "file.hashMismatch": "L'empreinte du fichier reçu ne correspond pas.",
  "file.invalid": "Fichier invalide.",

  "home.metaTitle": "Accueil",
  "home.metaDescription": "Nouveautés, actualités et baisses de prix de la semaine sur DealScan.",
  "home.newsTitle": "Nouveautés",
  "home.newsText": "Les nouvelles fonctions de DealScan apparaîtront ici.",
  "home.updatesTitle": "Actualités",
  "home.updatesText": "Les changements de politiques des enseignes seront annoncés ici.",
  "home.dropsTitle": "Baisses de la semaine",
  "home.dropsText":
    "Les baisses vérifiées s'afficheront dès que la surveillance des prix sera active.",
  "home.partnersTitle": "Offres partenaires",
  "home.partnersText": "Aucune offre partenaire pour le moment.",

  "auth.metaTitle": "Connexion",
  "auth.metaDescription":
    "Connectez-vous à DealScan pour récupérer la différence de prix sur vos achats.",
  "auth.signin": "Connexion",
  "auth.signup": "Créer un compte",
  "auth.forgot": "Mot de passe oublié",
  "auth.email": "Courriel",
  "auth.password": "Mot de passe",
  "auth.submitSignin": "Se connecter",
  "auth.submitSignup": "Créer mon compte",
  "auth.submitForgot": "Envoyer le lien",
  "auth.or": "ou",
  "auth.google": "Continuer avec Google",
  "auth.forgotLink": "Mot de passe oublié ?",
  "auth.haveAccount": "J'ai déjà un compte",
  "auth.sentTitle": "C'est envoyé",
  "auth.backToSignin": "Retour à la connexion",
  "auth.errEmailNotConfirmed": "Confirmez d'abord votre courriel.",
  "auth.errBadCredentials": "Courriel ou mot de passe incorrect.",
  "auth.errWeakPassword": "Mot de passe trop faible (8 caractères minimum).",
  "auth.errSignup": "Inscription impossible avec ce courriel.",
  "auth.errSend": "Envoi impossible. Réessayez.",
  "auth.errGoogle": "Connexion Google impossible.",
  "auth.sentSignup": "Vérifiez votre boîte de réception pour confirmer votre courriel.",
  "auth.sentForgot": "Si un compte existe, un lien de réinitialisation vous a été envoyé.",

  "wallet.metaTitle": "Wallet",
  "wallet.metaDescription": "Vos remboursements potentiels, réclamations et économies.",
  "wallet.unavailable": "Solde temporairement indisponible. Réessayez.",
  "wallet.loading": "Calcul de vos économies…",
  "wallet.partial":
    "Certaines transactions nécessitent un rapprochement. Les montants affichés sont partiels et excluent les achats concernés.",
  "wallet.totalSavings": "Total de vos économies",
  "wallet.thanks": "Grâce à DealScan",
  "wallet.potentialLeft": "Montant potentiel restant à récupérer : {amount}",
  "wallet.potentialNotReceived": "Un montant potentiel n'est pas un remboursement reçu.",
  "wallet.withdrawable": "Retirable : {amount}",
  "wallet.withdrawDisabled":
    "Les retraits restent désactivés tant qu'aucun fournisseur de paiement licencié n'est en place.",
  "wallet.eligible": "Admissible",
  "wallet.toConfirm": "À confirmer",
  "wallet.claimsInProgress": "Réclamations en cours",
  "wallet.received": "Remboursements reçus",
  "wallet.fichesTitle": "Fiches de remboursement",
  "wallet.fichePotential": "Remboursement potentiel — À confirmer en magasin · {amount}",
  "wallet.ficheNote":
    "Compté dans le montant potentiel, pas dans vos économies tant que vous ne l'avez pas confirmé reçu.",
  "wallet.emptyTitle": "Aucune opportunité pour l'instant",
  "wallet.emptyText":
    "Dès qu'une baisse de prix vérifiée concerne l'un de vos tickets, une fiche apparaîtra ici.",
  "wallet.obtainedTitle": "Remboursements obtenus",
  "wallet.receivedLine": "Remboursement reçu · {amount}",
  "wallet.confirmedOn": "Confirmé le {date}",
  "wallet.corrected": "Montant corrigé : {amount}.",
  "wallet.unchanged": "Le montant est déjà celui-ci.",
  "wallet.tooHighMax": "Montant trop élevé : au plus {amount} pour ce ticket.",
  "wallet.tooHigh": "Montant trop élevé pour ce ticket.",
  "wallet.invalidAmount": "Indiquez un montant supérieur à 0.",
  "wallet.notEditable": "Ce remboursement ne peut pas être modifié.",
  "wallet.correctionFailed": "Correction impossible. Réessayez dans un instant.",
  "wallet.actualReceived": "Montant réellement reçu ({currency})",

  "profile.metaTitle": "Profil et paramètres",
  "profile.metaDescription": "Gérez votre compte, votre région et vos préférences DealScan.",
  "profile.account": "Compte",
  "profile.displayName": "Nom affiché",
  "profile.regionLanguage": "Région et langue",
  "profile.country": "Pays",
  "profile.countryCanada": "Canada",
  "profile.province": "Province",
  "profile.choose": "Choisir",
  "profile.language": "Langue",
  "profile.currency": "Devise",
  "profile.timezone": "Fuseau horaire",
  "profile.preferences": "Préférences",
  "profile.notifications": "Notifications de baisses de prix",
  "profile.appearance": "Apparence",
  "profile.themeSystem": "Automatique",
  "profile.themeLight": "Clair",
  "profile.themeDark": "Sombre",
  "profile.emailImport": "Import par email",
  "profile.privacy": "Confidentialité",
  "profile.privacyText":
    "Vos tickets sont stockés de façon privée et ne sont visibles que par vous.",
  "profile.export": "Exporter mes données",
  "profile.exportFile": "dealscan-mes-donnees.json",
  "profile.signOut": "Se déconnecter",
  "profile.deleteAccount": "Supprimer mon compte",
  "profile.deleteTitle": "Supprimer définitivement votre compte ?",
  "profile.deleteText":
    "Vos tickets et toutes vos données seront effacés. Cette action est irréversible.",
  "profile.saveFailed": "Enregistrement impossible.",
  "profile.deleteFailed": "Suppression impossible.",
} as const;

export type MessageKey = keyof typeof fr;

const en: Record<MessageKey, string> = {
  "app.tagline": "Scan a receipt, get money back.",
  "app.description": "DealScan watches prices after you buy and helps you get the difference back.",
  "app.titleSuffix": "DealScan",

  "nav.main": "Main navigation",
  "nav.home": "Home",
  "nav.scanner": "Scan",
  "nav.tickets": "My receipts",
  "nav.wallet": "Wallet",
  "nav.policies": "Policies",
  "nav.notifications": "Notifications",
  "nav.notificationsUnread.one": "Notifications ({n} new)",
  "nav.notificationsUnread.other": "Notifications ({n} new)",
  "nav.profile": "Profile and settings",

  "common.unknown": "Unknown",
  "common.cancel": "Cancel",
  "common.save": "Save",
  "common.saving": "Saving…",
  "common.edit": "Edit",
  "common.delete": "Delete",
  "common.error": "Something went wrong.",
  "common.comingSoon": "Coming soon",
  "common.goHome": "Go home",
  "common.retry": "Try again",

  "error.notFoundTitle": "Page not found",
  "error.notFoundText": "The page you're looking for doesn't exist or has been moved.",
  "error.loadTitle": "This page didn't load",
  "error.loadText": "Something went wrong on our end. Try again or go back home.",

  "scanner.metaTitle": "Scan a receipt",
  "scanner.metaDescription": "Scan your receipt and DealScan watches for price drops for you.",
  "scanner.headline": "Scan a receipt,",
  "scanner.headlineAccent": "get money back.",
  "scanner.lead": "We watch prices after you buy and help you get the difference back.",
  "scanner.cta": "Scan a receipt",
  "scanner.featureWatch": "Price drops watched",
  "scanner.featurePolicies": "Verified policies",
  "scanner.featureRefunds": "Refunds tracked",

  "scan.titleChoose": "Scan a receipt",
  "scan.titlePreview": "Check your receipt",
  "scan.descChoose": "Choose how to add your receipt.",
  "scan.descPreview": "Make sure the whole receipt is visible and readable.",
  "scan.photo": "Take a photo",
  "scan.photoText": "Use your phone's camera",
  "scan.upload": "Upload a receipt",
  "scan.uploadText": "JPEG, PNG, HEIC or PDF, up to 15 MB",
  "scan.email": "Import by email",
  "scan.previewAlt": "Receipt preview",
  "scan.pdf": "PDF: {name}",
  "scan.restart": "Start over",
  "scan.confirm": "Confirm",
  "scan.duplicate": "This receipt is already saved.",
  "scan.uploadFailed": "The file could not be sent.",
  "scan.received": "Receipt received. Automatic analysis has started.",
  "file.unsupported": "Unsupported format. Use JPEG, PNG, HEIC or PDF.",
  "file.empty": "The file is empty.",
  "file.tooLarge": "The file is larger than 15 MB.",
  "file.notFound": "File not found.",
  "file.sizeMismatch": "The received file size doesn't match.",
  "file.hashMismatch": "The received file fingerprint doesn't match.",
  "file.invalid": "Invalid file.",

  "home.metaTitle": "Home",
  "home.metaDescription": "What's new, news and this week's price drops on DealScan.",
  "home.newsTitle": "What's new",
  "home.newsText": "New DealScan features will appear here.",
  "home.updatesTitle": "News",
  "home.updatesText": "Store policy changes will be announced here.",
  "home.dropsTitle": "This week's drops",
  "home.dropsText": "Verified price drops will appear once price monitoring is active.",
  "home.partnersTitle": "Partner offers",
  "home.partnersText": "No partner offers for now.",

  "auth.metaTitle": "Sign in",
  "auth.metaDescription": "Sign in to DealScan to get price differences back on your purchases.",
  "auth.signin": "Sign in",
  "auth.signup": "Create an account",
  "auth.forgot": "Forgot password",
  "auth.email": "Email",
  "auth.password": "Password",
  "auth.submitSignin": "Sign in",
  "auth.submitSignup": "Create my account",
  "auth.submitForgot": "Send the link",
  "auth.or": "or",
  "auth.google": "Continue with Google",
  "auth.forgotLink": "Forgot your password?",
  "auth.haveAccount": "I already have an account",
  "auth.sentTitle": "Sent",
  "auth.backToSignin": "Back to sign in",
  "auth.errEmailNotConfirmed": "Please confirm your email first.",
  "auth.errBadCredentials": "Incorrect email or password.",
  "auth.errWeakPassword": "Password too weak (at least 8 characters).",
  "auth.errSignup": "Sign-up isn't possible with this email.",
  "auth.errSend": "Couldn't send. Please try again.",
  "auth.errGoogle": "Google sign-in failed.",
  "auth.sentSignup": "Check your inbox to confirm your email.",
  "auth.sentForgot": "If an account exists, a reset link has been sent to you.",

  "wallet.metaTitle": "Wallet",
  "wallet.metaDescription": "Your potential refunds, claims and savings.",
  "wallet.unavailable": "Balance temporarily unavailable. Please try again.",
  "wallet.loading": "Calculating your savings…",
  "wallet.partial":
    "Some transactions need reconciliation. The amounts shown are partial and exclude the purchases involved.",
  "wallet.totalSavings": "Your total savings",
  "wallet.thanks": "Thanks to DealScan",
  "wallet.potentialLeft": "Potential amount still recoverable: {amount}",
  "wallet.potentialNotReceived": "A potential amount is not a received refund.",
  "wallet.withdrawable": "Withdrawable: {amount}",
  "wallet.withdrawDisabled":
    "Withdrawals stay disabled until a licensed payment provider is in place.",
  "wallet.eligible": "Eligible",
  "wallet.toConfirm": "To confirm",
  "wallet.claimsInProgress": "Claims in progress",
  "wallet.received": "Refunds received",
  "wallet.fichesTitle": "Refund cards",
  "wallet.fichePotential": "Potential refund — To confirm in store · {amount}",
  "wallet.ficheNote":
    "Counted in the potential amount, not in your savings until you confirm you received it.",
  "wallet.emptyTitle": "No opportunities yet",
  "wallet.emptyText":
    "As soon as a verified price drop affects one of your receipts, a card will appear here.",
  "wallet.obtainedTitle": "Refunds obtained",
  "wallet.receivedLine": "Refund received · {amount}",
  "wallet.confirmedOn": "Confirmed on {date}",
  "wallet.corrected": "Amount corrected: {amount}.",
  "wallet.unchanged": "The amount is already this value.",
  "wallet.tooHighMax": "Amount too high: at most {amount} for this receipt.",
  "wallet.tooHigh": "Amount too high for this receipt.",
  "wallet.invalidAmount": "Enter an amount greater than 0.",
  "wallet.notEditable": "This refund can't be changed.",
  "wallet.correctionFailed": "Correction failed. Please try again shortly.",
  "wallet.actualReceived": "Amount actually received ({currency})",

  "profile.metaTitle": "Profile and settings",
  "profile.metaDescription": "Manage your account, region and DealScan preferences.",
  "profile.account": "Account",
  "profile.displayName": "Display name",
  "profile.regionLanguage": "Region and language",
  "profile.country": "Country",
  "profile.countryCanada": "Canada",
  "profile.province": "Province",
  "profile.choose": "Choose",
  "profile.language": "Language",
  "profile.currency": "Currency",
  "profile.timezone": "Time zone",
  "profile.preferences": "Preferences",
  "profile.notifications": "Price drop notifications",
  "profile.appearance": "Appearance",
  "profile.themeSystem": "Automatic",
  "profile.themeLight": "Light",
  "profile.themeDark": "Dark",
  "profile.emailImport": "Email import",
  "profile.privacy": "Privacy",
  "profile.privacyText": "Your receipts are stored privately and are visible only to you.",
  "profile.export": "Export my data",
  "profile.exportFile": "dealscan-my-data.json",
  "profile.signOut": "Sign out",
  "profile.deleteAccount": "Delete my account",
  "profile.deleteTitle": "Permanently delete your account?",
  "profile.deleteText": "Your receipts and all your data will be erased. This can't be undone.",
  "profile.saveFailed": "Couldn't save.",
  "profile.deleteFailed": "Couldn't delete.",
};

export const MESSAGES: Record<Locale, Record<MessageKey, string>> = { fr, en };

export type MessageVars = Record<string, string | number>;

/** Looks up a message and fills `{name}` placeholders. Missing variables are left visible. */
export function translate(locale: Locale, key: MessageKey, vars?: MessageVars): string {
  const template = MESSAGES[locale][key] ?? MESSAGES[DEFAULT_LOCALE][key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

/** Chooses `<key>.one` / `<key>.other` with Canadian plural rules (French: 0 and 1 are singular). */
export function pluralKey<K extends string>(
  locale: Locale,
  base: K,
  n: number,
): `${K}.one` | `${K}.other` {
  const rule = new Intl.PluralRules(intlLocale(locale)).select(n);
  return rule === "one" ? `${base}.one` : `${base}.other`;
}

export function formatMoneyFor(locale: Locale, cents: number, currency = "CAD"): string {
  return new Intl.NumberFormat(intlLocale(locale), { style: "currency", currency }).format(
    cents / 100,
  );
}

export function formatDateFor(
  locale: Locale,
  value: string | number | Date,
  options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" },
): string {
  return new Date(value).toLocaleDateString(intlLocale(locale), options);
}

/** Page title shared by every route head. */
export function pageTitle(locale: Locale, key: MessageKey): string {
  return `${translate(locale, key)} — ${translate(locale, "app.titleSuffix")}`;
}
