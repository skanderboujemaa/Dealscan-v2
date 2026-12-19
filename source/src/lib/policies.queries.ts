import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { PolicyData } from "./policy-schema";

export interface PolicyRow {
  id: string;
  externalId: string;
  merchant: string;
  country: string;
  status: string;
  reviewDate: string | null;
  data: PolicyData;
}

export const policiesQuery = queryOptions({
  queryKey: ["policies"],
  queryFn: async (): Promise<PolicyRow[]> => {
    const { data, error } = await supabase
      .from("policies")
      .select("id, external_id, country, policy_status, review_date, data, merchants(name)")
      .order("external_id");
    if (error) throw error;
    return (data ?? [])
      .map((r) => ({
        id: r.id,
        externalId: r.external_id,
        merchant: r.merchants?.name ?? "",
        country: r.country,
        status: r.policy_status,
        reviewDate: r.review_date,
        data: r.data as unknown as PolicyData,
      }))
      .sort((a, b) => a.merchant.localeCompare(b.merchant, "fr"));
  },
  staleTime: 5 * 60_000,
});
