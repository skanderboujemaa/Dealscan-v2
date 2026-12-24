// Point d'extension « deuxième lecture » (DÉSACTIVÉ) : si la première lecture doute, un modèle plus puissant
// POURRAIT relire le ticket avant la file admin. Rien n'est branché : aucun appel, aucune dépense.
// Activation future : DEALSCAN_OCR_SECOND_PASS=true ET déverrouillage dans le code ET accord écrit.
import type { OcrV1Reading } from "./ocr-v1-schema";
import type { ReceiptCheck } from "./receipt-checks";

/** Modèle prévu pour la deuxième lecture (plus puissant que la première, Sonnet). Jamais appelé ici. */
export const SECOND_PASS_MODEL = "claude-opus-5-5";
/** Verrou dans le code : reste faux tant qu'une phase réelle n'a pas été autorisée par écrit. */
export const SECOND_PASS_UNLOCKED = false;

/** Lecteur de deuxième passe (implémentation réelle future). */
export interface SecondPassReader {
  readonly model: string;
  read(
    file: Blob,
    first: OcrV1Reading,
    checks: readonly ReceiptCheck[],
  ): Promise<OcrV1Reading | null>;
}

/** Seule la valeur exacte « true » demande la deuxième lecture ; toute autre valeur = désactivée. */
export const secondPassRequested = (env: Record<string, string | undefined>) =>
  env["DEALSCAN_OCR_SECOND_PASS"]?.trim().toLowerCase() === "true";

export type SecondPassDecision =
  | { run: false; reason: "not_needed" | "disabled" | "locked" | "no_reader" }
  | { run: true; reader: SecondPassReader };

/** Décide sans rien appeler. Aujourd'hui : toujours « non » (désactivée par défaut, verrouillée dans le code). */
export function decideSecondPass(
  env: Record<string, string | undefined>,
  checks: readonly ReceiptCheck[],
  reader: SecondPassReader | null = null,
): SecondPassDecision {
  if (!checks.length) return { run: false, reason: "not_needed" };
  if (!secondPassRequested(env)) return { run: false, reason: "disabled" };
  if (!SECOND_PASS_UNLOCKED) return { run: false, reason: "locked" };
  if (!reader) return { run: false, reason: "no_reader" };
  return { run: true, reader };
}
