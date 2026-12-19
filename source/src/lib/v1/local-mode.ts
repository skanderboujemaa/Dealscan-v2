// Garde des modes « simulés » de la V1 (OCR simulé, relevé de prix simulé…).
// Autorisés UNIQUEMENT sur une base locale jetable, jamais en production. Tout doute = refus.

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLocalSupabaseUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" && LOCAL_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

/** Raison du refus, ou null si la simulation locale est permise. */
export function v1SimulationRefusal(env: Record<string, string | undefined>): string | null {
  if (env["DEALSCAN_V1_SIMULATION"] !== "true") return "simulation_disabled";
  if (env["NODE_ENV"] === "production") return "production";
  if (!isLocalSupabaseUrl(env["SUPABASE_URL"])) return "database_not_local";
  const browserUrl = env["VITE_SUPABASE_URL"];
  if (browserUrl && !isLocalSupabaseUrl(browserUrl)) return "database_not_local";
  return null;
}

export const v1SimulationAllowed = (env: Record<string, string | undefined>) =>
  v1SimulationRefusal(env) === null;
