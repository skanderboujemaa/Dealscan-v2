// Only request-scoped provider billing is authoritative. An account delta is never a receipt.
export function explicitRequestCredits(info) {
  const v = info?.credits_used_this_request;
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 2147483647 ? v : null;
}
