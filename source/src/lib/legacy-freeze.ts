// Gel de l'ancien moteur : avec DEALSCAN_DATA_MODEL=v1, toute fonction serveur de l'ancien moteur refuse de
// s'exécuter. Rien n'est supprimé : le code ancien reste en place et refonctionne si le modèle redevient « legacy ».
import { createMiddleware } from "@tanstack/react-start";
import { dataModel } from "./v1/app-mode";

export const LEGACY_FROZEN = "legacy_frozen";

/** Vrai quand l'ancien moteur doit rester inaccessible. */
export const legacyFrozen = (env: Record<string, string | undefined>) => dataModel(env) === "v1";

export const legacyOnly = createMiddleware({ type: "function" }).server(async ({ next }) => {
  if (legacyFrozen(process.env)) throw new Error(LEGACY_FROZEN);
  return next();
});

/** Routes HTTP de l'ancien moteur (workers, pilote) : réponse 503 en V1, avant toute autre vérification. */
export const legacyFrozenResponse = () =>
  legacyFrozen(process.env) ? new Response("Legacy engine frozen (V1)", { status: 503 }) : null;
