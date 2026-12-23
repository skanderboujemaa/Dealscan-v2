// Fonctions serveur du Price Protect SIMULÉ. Le navigateur n'envoie que des identifiants et un choix ; le serveur
// décide de tout (montants, codes, budget, expiration).
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { dataModel } from "./app-mode";
import { requireV1Consent } from "./consent-middleware";
import { v1SimulationRefusal } from "./local-mode";
import { PROTECT_CHOICES } from "./protect-v1";
import type { V1Db } from "./receipts-v1.server";
import { SIMULATED_MAX_DAY_OFFSET } from "./simulated-price-provider";

function requireV1() {
  if (dataModel(process.env) !== "v1") throw new Error("v1_disabled");
}
const adminDb = async () =>
  (await import("@/integrations/supabase/client.server")).supabaseAdmin as unknown as V1Db;

export const simulatePriceProtectV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) =>
    z
      .object({
        itemId: z.string().uuid(),
        dayOffset: z.number().int().min(0).max(SIMULATED_MAX_DAY_OFFSET),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    requireV1();
    const { simulatePriceProtect } = await import("./protect-v1.server");
    return simulatePriceProtect(await adminDb(), context.userId, data, process.env);
  });

export const chooseProtectV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) =>
    z.object({ eventId: z.string().uuid(), choice: z.enum(PROTECT_CHOICES) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    requireV1();
    const { chooseProtect } = await import("./protect-v1.server");
    return chooseProtect(await adminDb(), context.userId, data, process.env);
  });

export const markRewardUsedV1 = createServerFn({ method: "POST" })
  .middleware([requireV1Consent])
  .validator((d) => z.object({ rewardId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    requireV1();
    const { markRewardUsed } = await import("./protect-v1.server");
    return {
      status: await markRewardUsed(await adminDb(), context.userId, data.rewardId, process.env),
    };
  });

export const listMyProtectV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .handler(async ({ context }) => {
    requireV1();
    const { listMyProtect } = await import("./protect-v1.server");
    return {
      events: await listMyProtect(
        context.supabase as unknown as V1Db,
        await adminDb(),
        context.userId,
      ),
    };
  });

export const getMyProtectEventV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .validator((d) => z.object({ eventId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    requireV1();
    const { getMyProtectEvent } = await import("./protect-v1.server");
    return {
      event: await getMyProtectEvent(
        context.supabase as unknown as V1Db,
        await adminDb(),
        context.userId,
        data.eventId,
      ),
    };
  });

/**
 * Bannière de marque locale : premier fichier image de public/brands-local (dossier non versionné), seulement en
 * simulation locale. Le nom du fichier devient le nom affiché de la marque de démonstration. Aucun téléchargement.
 */
export const getLocalBrandV1 = createServerFn({ method: "GET" })
  .middleware([requireV1Consent])
  .handler(async () => {
    requireV1();
    if (v1SimulationRefusal(process.env)) return { local: null };
    const { readdir } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { pickLocalBrand } = await import("./protect-v1");
    let files: string[] = [];
    try {
      files = await readdir(join(process.cwd(), "public", "brands-local"));
    } catch {
      return { local: null };
    }
    const hit = pickLocalBrand(files);
    return {
      local: hit ? { name: hit.name, url: `/brands-local/${encodeURIComponent(hit.file)}` } : null,
    };
  });
