import { z } from "zod";

export const policySchema = z.object({
  id: z.string().min(1),
  merchant: z.string().min(1),
  country: z.string().length(2),
  currency: z.string().length(3),
  version: z.number().int().positive(),
  review_date: z.string().nullable().optional(),
  post_purchase: z.boolean().nullable().optional(),
  days: z.number().nullable().optional(),
  start: z.string().nullable().optional(),
  channels: z.array(z.string()).nullable().optional(),
  own_price: z.boolean().nullable().optional(),
  competitor_price: z.boolean().nullable().optional(),
  conditions: z.array(z.string()).nullable().optional(),
  exclusions: z.array(z.string()).nullable().optional(),
  claim: z.string().nullable().optional(),
  source_urls: z.array(z.string()).nullable().optional(),
  notes: z.string().nullable().optional(),
  policy_status: z.string().min(1),
  automatic_eligibility_enabled: z.boolean().nullable().optional(),
  price_source_status: z.string().nullable().optional(),
  perishables: z.boolean().nullable().optional(),
  refund_method: z.string().nullable().optional(),
  /** Canaux dont le prix est accepté comme référence (ex. prix en ligne pour un achat en magasin) ; absent = inconnu. */
  price_channels: z.array(z.string()).nullable().optional(),
  /** Règles complémentaires de la bibliothèque CA V4 ; absentes = non précisées. */
  max_adjustments: z.number().int().positive().nullable().optional(),
  member_days: z.number().int().positive().nullable().optional(),
  electronics_days: z.number().int().positive().nullable().optional(),
  sale_purchase_days: z.number().int().positive().nullable().optional(),
  excluded_regions: z.array(z.string()).nullable().optional(),
  /** Garantie concurrentielle distincte : ne jamais lui appliquer `days`. */
  competitor_days: z.number().int().positive().nullable().optional(),
  competitor_window: z.string().nullable().optional(),
  competitor_bonus_fraction: z.number().min(0).max(1).nullable().optional(),
  competitor_conditions: z.array(z.string()).nullable().optional(),
});
export type PolicyData = z.infer<typeof policySchema>;

export const policyLibrarySchema = z.object({
  schema_version: z.string(),
  country: z.string().length(2),
  import_mode: z.string(),
  created: z.string().nullable().optional(),
  library_version: z.string().nullable().optional(),
  revision_note: z.string().nullable().optional(),
  rules: z.record(z.string(), z.unknown()).nullable().optional(),
  policies: z.array(z.unknown()),
});

export interface LibraryValidation {
  valid: PolicyData[];
  errors: { index: number; id: string | null; message: string }[];
}

/** Validates a library; per the library rules, imports never enable automatic eligibility. */
export function validatePolicyLibrary(input: unknown): LibraryValidation {
  const root = z.object({ policies: z.array(z.unknown()) }).safeParse(input);
  if (!root.success) return { valid: [], errors: [{ index: -1, id: null, message: "Structure invalide" }] };
  const valid: PolicyData[] = [];
  const errors: LibraryValidation["errors"] = [];
  const seen = new Set<string>();
  root.data.policies.forEach((raw, index) => {
    const r = policySchema.safeParse(raw);
    if (r.success && seen.has(r.data.id)) errors.push({ index, id: r.data.id, message: "id en double" });
    else if (r.success) {
      seen.add(r.data.id);
      valid.push({ ...r.data, automatic_eligibility_enabled: false });
    }
    else {
      const id = typeof raw === "object" && raw !== null && "id" in raw ? String((raw as { id: unknown }).id) : null;
      errors.push({ index, id, message: r.error.issues.map((i) => i.path.join(".")).join(", ") });
    }
  });
  return { valid, errors };
}

export const POLICY_STATUS_LABELS: Record<string, { label: string; tone: "success" | "warning" }> = {
  confirmed_scope: { label: "Portée confirmée", tone: "success" },
  confirmed_with_review: { label: "À confirmer en magasin", tone: "warning" },
};

export const CHANNEL_LABELS: Record<string, string> = { store: "Magasin", online: "En ligne", app: "Application", phone: "Téléphone" };

/** Null means unknown, never "no restriction". */
export function describeBool(v: boolean | null | undefined): string {
  if (v === true) return "Oui";
  if (v === false) return "Non";
  return "Inconnu";
}
