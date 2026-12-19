import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

/** Per-job client. Never share its lease headers with another request or external catalog. */
export function createIdentityClient(jobId: string, lease: string) {
  const url = process.env["SUPABASE_URL"];
  const key = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  if (!url || !key) throw new Error("identity_database_unavailable");
  const origin = new URL(url).origin;
  const scopedFetch: typeof fetch = (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    if (target.origin !== origin || !target.pathname.startsWith("/rest/v1/")) throw new Error("identity_transport_scope");
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) new Headers(init.headers).forEach((v, k) => headers.set(k, v));
    headers.set("x-dealscan-job", jobId);
    headers.set("x-dealscan-lease", lease);
    headers.set("apikey", key);
    if ((key.startsWith("sb_secret_") || key.startsWith("sb_publishable_")) && headers.get("authorization") === `Bearer ${key}`) headers.delete("authorization");
    return fetch(input, { ...init, headers, redirect: "error" });
  };
  return createClient<Database>(url, key, {
    global: { fetch: scopedFetch },
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
}
