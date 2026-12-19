import { z } from "zod";
/** Autorisation d'identification lue en base (ds_ident_pilot_binding) : rien ne vient de l'appelant. */
export const identBindingSchema = z.object({
  grantId: z.string().uuid(),
  userId: z.string().uuid(),
  expectedGtin: z.string().regex(/^\d{14}$/),
  storeId: z.string().regex(/^\d{1,30}$/),
  purpose: z.enum(["identify", "merchant_match"]).optional(),
  attempts: z.array(z.object({ id: z.string().uuid(), operation: z.string(), state: z.string(), credits: z.number().nullable(), result: z.unknown() })),
});
export type IdentBinding = z.infer<typeof identBindingSchema>;
