// Modèle de données servi par l'app. « legacy » (par défaut) = ancien moteur gelé ; « v1 » = schéma compact db/v1.
// Les deux bases ont des tables de même nom : une app ne parle qu'à l'une des deux.
import { v1SimulationAllowed } from "./local-mode";

export type DataModel = "legacy" | "v1";
export const dataModel = (env: Record<string, string | undefined>): DataModel =>
  env["DEALSCAN_DATA_MODEL"] === "v1" ? "v1" : "legacy";
export const appMode = (env: Record<string, string | undefined>) => ({
  dataModel: dataModel(env),
  /** Booléen seulement : aucune valeur d'environnement n'est envoyée au navigateur. */
  simulation: dataModel(env) === "v1" && v1SimulationAllowed(env),
});
