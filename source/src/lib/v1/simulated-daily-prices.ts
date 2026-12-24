// Prix en ligne FICTIFS de la tâche quotidienne simulée (fichier à part ; aucun vrai prix, aucun appel).
import { z } from "zod";
import raw from "../../../data/simulated-prices/daily.json";
import { isSimulatedPrice } from "./simulated-price-provider";
import { isSku } from "./price-provider";

const schema = z.strictObject({
  _about: z.string(),
  fictitious: z.literal(true),
  prices: z.record(
    z.string().refine((s) => isSku(s), "sku"),
    z.number().refine((v) => isSimulatedPrice(v), "price"),
  ),
});

export const SIMULATED_DAILY_PRICES: Readonly<Record<string, number>> = schema.parse(raw).prices;
