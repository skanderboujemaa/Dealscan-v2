// Garde-fous du FUTUR test OCR réel (API Anthropic, modèle Sonnet). Phase 6a : AUCUN appel réel n'est branché.
// - la clé est lue côté serveur uniquement, depuis .env.local (jamais dans le code, jamais dans le chat) ;
// - clé vide = message clair, rien n'est envoyé, aucune réservation consommée ;
// - plafond global quotidien : v1_settings.ocr_global_daily_limit (1 par défaut depuis 0010) + 3 lectures / utilisateur / jour ;
// - un seul envoi par lecture réservée, aucune nouvelle tentative ; réponse validée par le schéma strict.
import {
  anthropicApiKey,
  buildOcrRequest,
  OcrProviderError,
  sendOcrRequest,
  type FetchLike,
} from "../receipt-ocr-anthropic";
import { selectReceiptOcrModel, type ReceiptOcrModel } from "../receipt-ocr-config";
import {
  OCR_V1_INSTRUCTIONS,
  OCR_V1_JSON_SCHEMA,
  parseOcrV1,
  toReceiptExtraction,
} from "./ocr-v1-schema";

export type OcrProviderChoice = "simulated" | "anthropic";

/** Fournisseur demandé. Vide = simulé. Toute autre valeur est refusée (aucune supposition). */
export function ocrProviderChoice(env: Record<string, string | undefined>): OcrProviderChoice {
  const v = env["DEALSCAN_V1_OCR_PROVIDER"]?.trim() ?? "";
  if (v === "" || v === "simulated") return "simulated";
  if (v === "anthropic") return "anthropic";
  throw new Error("DEALSCAN_V1_OCR_PROVIDER doit valoir « simulated » ou « anthropic ».");
}

/** Phase 6a : la lecture réelle reste verrouillée dans le code, quels que soient les réglages. */
export const REAL_OCR_UNLOCKED = false;

export type OcrReadiness =
  | { ready: true; provider: OcrProviderChoice; model: ReceiptOcrModel | null }
  | {
      ready: false;
      provider: OcrProviderChoice;
      model: ReceiptOcrModel | null;
      code: "missing_key" | "locked" | "bad_config";
      message: { fr: string; en: string };
    };

/** État du futur test réel, sans aucun appel réseau. Ne révèle jamais la clé (ni sa longueur). */
export function ocrReadiness(env: Record<string, string | undefined>): OcrReadiness {
  let provider: OcrProviderChoice;
  let model: ReceiptOcrModel;
  try {
    provider = ocrProviderChoice(env);
    model = selectReceiptOcrModel(env["DEALSCAN_RECEIPT_OCR_MODEL"]);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Configuration OCR invalide.";
    return {
      ready: false,
      provider: "simulated",
      model: null,
      code: "bad_config",
      message: {
        fr: msg,
        en: "Invalid OCR configuration (DEALSCAN_V1_OCR_PROVIDER or DEALSCAN_RECEIPT_OCR_MODEL).",
      },
    };
  }
  if (provider === "simulated") return { ready: true, provider, model: null };
  if (!anthropicApiKey(env))
    return {
      ready: false,
      provider,
      model,
      code: "missing_key",
      message: {
        fr: "Clé ANTHROPIC_API_KEY vide : ajoute-la seulement dans source/.env.local (jamais dans le code ni dans le chat). Aucune lecture n'a été envoyée.",
        en: "ANTHROPIC_API_KEY is empty: add it only to source/.env.local (never in the code or the chat). No reading was sent.",
      },
    };
  if (!REAL_OCR_UNLOCKED)
    return {
      ready: false,
      provider,
      model,
      code: "locked",
      message: {
        fr: "Lecture OCR réelle verrouillée (phase 6a) : elle sera ouverte seulement avec ton accord écrit. Aucune lecture n'a été envoyée.",
        en: "Real OCR reading is locked (phase 6a): it will only be opened with your written approval. No reading was sent.",
      },
    };
  return { ready: true, provider, model };
}

/**
 * Une lecture réelle (pour le futur test). `fetchImpl` est injecté : les tests passent un faux, jamais le vrai réseau.
 * Refuse tant que `ocrReadiness` n'est pas prêt. Réponse hors schéma = refus propre.
 */
export async function readReceiptWithAnthropic(
  env: Record<string, string | undefined>,
  fetchImpl: FetchLike,
  file: { bytes: ArrayBuffer; mimeType: string },
) {
  const r = ocrReadiness(env);
  if (!r.ready || r.provider !== "anthropic" || !r.model) {
    const code = r.ready ? "locked" : r.code;
    throw new OcrProviderError(
      code === "missing_key" ? "missing_key" : "rejected",
      r.ready ? "Lecture réelle non demandée." : r.message.fr,
    );
  }
  const key = anthropicApiKey(env)!;
  const request = buildOcrRequest({
    model: r.model,
    bytes: file.bytes,
    mimeType: file.mimeType,
    instructions: OCR_V1_INSTRUCTIONS,
    schema: OCR_V1_JSON_SCHEMA as unknown as Record<string, unknown>,
  });
  const out = await sendOcrRequest(fetchImpl, key, request);
  const parsed = parseOcrV1(out.text);
  if (!parsed.ok)
    throw new OcrProviderError(
      "invalid_response",
      `Réponse OCR refusée (${parsed.code}).`,
      null,
      out.requestId,
    );
  return {
    extraction: toReceiptExtraction(parsed.reading),
    usage: out.usage,
    model: out.servedModel,
    requestId: out.requestId,
  };
}
