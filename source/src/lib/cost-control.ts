/** Read-only, bounded pilot dashboard. Never treats absent amounts as zero. */
export type CostControlRow = { day: string; provider: string; engine: string; merchant: string; commercialCad: number | null; paidCad: number | null; status: string; failed: boolean };
export type CostFilter = { start: string; end: string; provider?: string; engine?: string; merchant?: string };
export function filterCosts(rows: CostControlRow[], f: CostFilter) {
  return rows.filter(r => r.day >= f.start && r.day <= f.end && (!f.provider || r.provider === f.provider) && (!f.engine || r.engine === f.engine) && (!f.merchant || r.merchant === f.merchant));
}
export function costTotals(rows: CostControlRow[]) {
  const sum = (key: 'paidCad' | 'commercialCad') => {
    const known = rows.filter(r => r[key] !== null);
    return { amount: known.length ? known.reduce((s,r)=>s+r[key]!,0) : null, unknown: rows.length-known.length };
  };
  return { paid: sum('paidCad'), commercial: sum('commercialCad'), operations: rows.length, estimated: rows.filter(r=>r.status==='estimated').length, failed: rows.filter(r=>r.failed).length };
}
export function costByDay(rows: CostControlRow[]) {
  const days = new Map<string,CostControlRow[]>();
  for(const r of rows) { const group = days.get(r.day) ?? []; group.push(r); days.set(r.day,group); }
  return [...days].sort(([a],[b])=>a.localeCompare(b)).map(([day,group])=>({day,...costTotals(group)}));
}
