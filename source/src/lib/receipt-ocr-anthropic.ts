// Fournisseur OCR « API Anthropic » : règles pures (construction de la requête, lecture de la réponse, classement des erreurs).
// Aucun appel réseau ici : l'envoi est fait par receipt-ocr.server.ts avec un `fetch` injectable (tests sans appel réel).
import type { OcrUsage } from "./ocr-usage";
import type { ReceiptOcrModel } from "./receipt-ocr-config";

export const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_API_VERSION = "2026-10-21";
/** Bêta du repli côté serveur en cas de refus (`fallbacks: "default"`), seulement pour les modèles qui l'acceptent. */
export const ANTHROPIC_FALLBACK_BETA = "server-side-fallback-2026-07-01";
const FALLBACK_MODELS: readonly ReceiptOcrModel[] = ["claude-opus-5-5", "claude-sonnet-5-5"];
/** Plafond par lecture (réflexion comprise). Requête non diffusée en continu : 16 000 reste sous les délais HTTP. */
export const OCR_MAX_TOKENS = 16_000;
export const OCR_TIMEOUT_MS = 200_000;

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

/** Catégorie d'échec, utilisée par le worker pour décider : pause, nouvelle tentative ou arrêt définitif. */
export type OcrFailureKind =
  | "missing_key" // aucune clé : rien n'est envoyé, aucune réservation ne doit être consommée
  | "payment" // 402 : crédits ou facturation à régulariser
  | "permission" // 401 / 403 : clé invalide ou non autorisée
  | "rate_limit" // 429 : limite temporaire ou plafond de dépense mensuel
  | "rejected" // 400, 404, 409, 413, format refusé, ou refus du modèle
  | "invalid_response" // réponse sans texte structuré, tronquée, ou non JSON
  | "server" // 5xx, 529
  | "network"
  | "timeout";

export class OcrProviderError extends Error {
  constructor(
    readonly kind: OcrFailureKind,
    message: string,
    readonly status: number | null = null,
    readonly requestId: string | null = null,
  ) {
    super(message);
    this.name = "OcrProviderError";
  }
}

/** La clé est lue côté serveur seulement ; vide ou absente = aucune lecture possible. */
export function anthropicApiKey(env: Record<string, string | undefined>): string | null {
  const key = env["ANTHROPIC_API_KEY"]?.trim();
  return key ? key : null;
}

export type OcrRequestInput = {
  model: ReceiptOcrModel;
  bytes: ArrayBuffer;
  mimeType: string;
  instructions: string;
  schema: Record<string, unknown>;
};

/** Corps de POST /v1/messages : le document avant la consigne, sortie JSON imposée par le schéma. */
export function buildOcrRequest(input: OcrRequestInput) {
  const data = Buffer.from(input.bytes).toString("base64");
  let media: Record<string, unknown>;
  if (input.mimeType === "application/pdf")
    media = { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
  else if (IMAGE_TYPES.has(input.mimeType))
    media = { type: "image", source: { type: "base64", media_type: input.mimeType, data } };
  else
    throw new OcrProviderError(
      "rejected",
      `Format non pris en charge pour la lecture OCR : ${input.mimeType}.`,
    );
  const fallback = FALLBACK_MODELS.includes(input.model);
  const body: Record<string, unknown> = {
    model: input.model,
    max_tokens: OCR_MAX_TOKENS,
    system: input.instructions,
    messages: [
      {
        role: "user",
        content: [
          media,
          {
            type: "text",
            text: "Lis ce ticket et retourne uniquement le résultat conforme au schéma JSON demandé.",
          },
        ],
      },
    ],
    output_config: { format: { type: "json_schema", schema: input.schema } },
    ...(fallback ? { fallbacks: "default" } : {}),
  };
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "anthropic-version": ANTHROPIC_API_VERSION,
    ...(fallback ? { "anthropic-beta": ANTHROPIC_FALLBACK_BETA } : {}),
  };
  return { body, headers };
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const token = (n: unknown) =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;

/** Jetons facturés déclarés par l'API (cache compris dans l'entrée) ; rien n'est deviné. */
export function usageFromResponse(response: unknown): OcrUsage | null {
  if (!isObj(response) || !isObj(response["usage"])) return null;
  const u = response["usage"];
  const parts = [
    u["input_tokens"],
    u["cache_creation_input_tokens"],
    u["cache_read_input_tokens"],
  ].map(token);
  const input = parts.every((p) => p === null)
    ? null
    : parts.reduce<number>((a, b) => a + (b ?? 0), 0);
  const output = token(u["output_tokens"]);
  const result = {
    inputTokens: input,
    outputTokens: output,
    totalTokens: input != null && output != null ? input + output : null,
  };
  return Object.values(result).some((n) => n !== null) ? result : null;
}

/** Texte JSON de la réponse. Seul `end_turn` est accepté : refus, troncature ou pause ne sont jamais lus comme un ticket. */
export function readOcrResponse(response: unknown): {
  text: string;
  servedModel: string | null;
  requestId: string | null;
  usage: OcrUsage | null;
} {
  if (!isObj(response)) throw new OcrProviderError("invalid_response", "Réponse OCR illisible.");
  const requestId = typeof response["id"] === "string" ? response["id"] : null;
  const stop = response["stop_reason"];
  if (stop === "refusal")
    throw new OcrProviderError(
      "rejected",
      "Le fournisseur OCR a refusé ce document.",
      null,
      requestId,
    );
  if (stop === "max_tokens")
    throw new OcrProviderError(
      "invalid_response",
      "Lecture OCR tronquée (limite de longueur atteinte).",
      null,
      requestId,
    );
  if (stop !== "end_turn")
    throw new OcrProviderError("invalid_response", "Lecture OCR incomplète.", null, requestId);
  const content = Array.isArray(response["content"]) ? response["content"] : [];
  const text = content
    .filter(
      (b): b is Record<string, unknown> =>
        isObj(b) && b["type"] === "text" && typeof b["text"] === "string",
    )
    .map((b) => b["text"] as string)
    .join("");
  if (!text)
    throw new OcrProviderError(
      "invalid_response",
      "Le fournisseur OCR n'a retourné aucun texte structuré.",
      null,
      requestId,
    );
  return {
    text,
    servedModel: typeof response["model"] === "string" ? response["model"] : null,
    requestId,
    usage: usageFromResponse(response),
  };
}

/** Classe une réponse HTTP en échec, d'après le statut seulement (jamais d'après le texte du message). */
export function errorFromStatus(status: number, requestId: string | null): OcrProviderError {
  const kind: OcrFailureKind =
    status === 402
      ? "payment"
      : status === 401 || status === 403
        ? "permission"
        : status === 429
          ? "rate_limit"
          : status === 504
            ? "timeout"
            : status >= 500
              ? "server"
              : "rejected";
  return new OcrProviderError(kind, `Fournisseur OCR : échec HTTP ${status}.`, status, requestId);
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

/** Un seul envoi, jamais de nouvelle tentative ici : la réservation OCR couvre exactement un appel potentiellement facturé. */
export async function sendOcrRequest(
  fetchImpl: FetchLike,
  apiKey: string,
  request: ReturnType<typeof buildOcrRequest>,
  timeoutMs = OCR_TIMEOUT_MS,
) {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl(ANTHROPIC_MESSAGES_URL, {
      method: "POST",
      headers: { ...request.headers, "x-api-key": apiKey },
      body: JSON.stringify(request.body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timedOut =
      error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new OcrProviderError(
      timedOut ? "timeout" : "network",
      timedOut ? "Délai de lecture OCR dépassé." : "Fournisseur OCR injoignable.",
    );
  }
  const requestId = res.headers.get("request-id");
  if (!res.ok) throw errorFromStatus(res.status, requestId);
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new OcrProviderError("invalid_response", "Réponse OCR non JSON.", res.status, requestId);
  }
  // L'identifiant de requête (en-tête request-id) sert au support ; à défaut, l'identifiant du message.
  const read = readOcrResponse(json);
  return { ...read, requestId: requestId ?? read.requestId };
}
