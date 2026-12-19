import { exactCatalogGtin } from './product-identity.ts';
import { verifyPrice, type Ctx, type Evidence } from './price-verify.ts';

/** Pure pre-publication gate. Inputs must come from trusted persistent records,
 * never browser input. A passing result is NOT authority to write or dispatch. */
export type SettlementProof = { taskId: string; attempt: number; state: string; reserved: number; charged: number | null };
export type BoundTask = { id: string; attempt: number; provider: string; itemId: string; context: Ctx; authorized: boolean };
export type ProviderProof = { taskId: string; attempt: number; provider: string; itemId: string; evidence: Evidence };
export function qualifyPublication(task: BoundTask, charge: SettlementProof, proof: ProviderProof, now: Date) {
  const reasons: string[] = [];
  if (!task.authorized) reasons.push('authorization_missing');
  if (!task.id || !Number.isSafeInteger(task.attempt) || task.attempt < 1 || !task.itemId ||
      task.id !== charge.taskId || task.id !== proof.taskId || task.attempt !== charge.attempt || task.attempt !== proof.attempt ||
      task.provider !== proof.provider || task.itemId !== proof.itemId) reasons.push('binding_mismatch');
  if (!['scavio_walmart_ca','bluecart_walmart_ca'].includes(task.provider)) reasons.push('provider_unapproved');
  if (charge.state !== 'settled' || !Number.isFinite(charge.reserved) || charge.reserved <= 0 ||
      charge.charged === null || !Number.isFinite(charge.charged) || charge.charged < 0 || charge.charged > charge.reserved) reasons.push('settlement_invalid');
  const e = proof.evidence;
  if (!exactCatalogGtin(task.context.gtin, e.gtin)) reasons.push('gtin_invalid');
  // The variant is independently supplied by the trusted context and offer. Never derive it from GTIN alone.
  if (!task.context.variant_key.trim() || !e.variant_key?.trim()) reasons.push('variant_unproven');
  if (e.kind !== 'advertised' && e.kind !== 'verified') reasons.push('kind_invalid');
  if (e.unit_price === null || !Number.isFinite(e.unit_price) || e.unit_price <= 0) reasons.push('price_invalid');
  const checks = verifyPrice(e, task.context, now);
  if (!checks.passed) reasons.push('evidence_rejected');
  return { readyForTransactionalReview: reasons.length === 0, reasons, checks: checks.checks };
}

/** Bind evidence to persisted observation before eligibility evaluation. */
export function observationEvidenceMatches(row: { kind: string; merchant_id: string; unit_price: number | string; currency: string; identity_confirmed: boolean; usage_rights: string; evidence: unknown }, merchantId: string, e: Evidence): boolean {
  if (!['advertised','verified'].includes(row.kind) || row.kind !== e.kind || row.merchant_id !== merchantId || !row.identity_confirmed ||
      row.usage_rights !== 'internal_use_and_mutualization' || row.usage_rights !== e.usage_rights || row.currency !== e.currency ||
      e.unit_price === null || !Number.isFinite(e.unit_price) || e.unit_price <= 0 || Number(row.unit_price) !== e.unit_price) return false;
  if (!row.evidence || typeof row.evidence !== 'object' || Array.isArray(row.evidence)) return false;
  const stored = row.evidence as Record<string, unknown>;
  const fields = ['gtin','variant_key','seller','zone_key','channel','unit_price','currency','fetched_at','available','usage_rights'] as const;
  return fields.every(k => Object.hasOwn(stored,k) && stored[k] === e[k]);
}
