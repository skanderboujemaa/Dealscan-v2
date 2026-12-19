import { useState } from 'react';
import { previewSelection, sortMonitoringCandidates, type MonitoringCandidate } from '@/lib/monitoring-quota';
import { useLocale } from '@/hooks/use-locale';

/** Pilot UI. Parent supplies authoritative candidates and balance; callback must reserve on server.
 * Not mounted in production; reservation and actual activation are separate operations. */
export function MonitoringSelection({ candidates, remaining, onReserve }: {
  candidates: MonitoringCandidate[]; remaining: number; onReserve: (ids: string[]) => Promise<void>;
}) {
  const { t, money } = useLocale();
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const preview = previewSelection(candidates, selected, remaining);
  async function confirm() {
    if (pending || !preview.canConfirm) return;
    setPending(true); setError(false);
    try { await onReserve(preview.newIds); setSelected([]); }
    catch { setError(true); }
    finally { setPending(false); }
  }
  return <section className="space-y-3 rounded-3xl border border-border bg-card p-4">
    <h3 className="font-semibold">{t('monitorSelect.title')}</h3>
    <p className="text-sm text-muted-foreground">{t('monitorSelect.intro',{n:remaining})}</p>
    {sortMonitoringCandidates(candidates).map(c => <label key={c.id} className="flex items-center gap-3 rounded-xl border border-border p-3">
      <input type="checkbox" checked={c.alreadyReserved || selected.includes(c.id)} disabled={pending || c.alreadyReserved || !c.selectable}
        onChange={e=>setSelected(old=>e.target.checked?[...new Set([...old,c.id])]:old.filter(id=>id!==c.id))}/>
      <span className="flex-1 text-sm">{c.label}<span className="block text-xs text-muted-foreground">{c.alreadyReserved?t('monitorSelect.reserved'):c.selectable?t('monitorSelect.selectable'):t('monitorSelect.unavailable')}</span></span>
      <span>{money(c.paidCents)}</span>
    </label>)}
    <p aria-live="polite" className="text-sm">{t('monitorSelect.summary',{required:preview.required,remaining:Math.max(0,preview.remainingAfter)})}</p>
    {preview.remainingAfter<0 && <p role="alert">{t('monitorSelect.insufficient')}</p>}
    {error && <p role="alert">{t('monitorSelect.failed')}</p>}
    <button type="button" disabled={!preview.canConfirm || pending} onClick={confirm} className="w-full rounded-xl bg-primary p-3 text-primary-foreground disabled:opacity-50">{pending?t('monitorSelect.checking'):t('monitorSelect.reserve',{n:preview.required})}</button>
    <p className="text-xs text-muted-foreground">{t('monitorSelect.pilotNote')}</p>
  </section>;
}
