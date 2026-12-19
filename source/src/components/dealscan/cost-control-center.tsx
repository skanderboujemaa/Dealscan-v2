import { useState } from 'react';
import { costByDay, costTotals, filterCosts, type CostControlRow } from '@/lib/cost-control';
const money = (n: number | null) => n === null ? 'Inconnu' : new Intl.NumberFormat('fr-CA',{style:'currency',currency:'CAD',maximumFractionDigits:4}).format(n);
const fieldClass = 'w-full rounded-lg border border-border bg-background p-2 text-sm';
export function CostControlCenter({ rows, generatedAt, onRefresh, refreshing }: { rows: CostControlRow[]; generatedAt: string; onRefresh:()=>void; refreshing:boolean }) {
  const today = generatedAt.slice(0,10);
  const [start,setStart] = useState(today.slice(0,7)+'-01');
  const [end,setEnd] = useState(today);
  const [provider,setProvider] = useState(''); const [engine,setEngine] = useState(''); const [merchant,setMerchant] = useState('');
  const filtered = filterCosts(rows,{start,end,provider,engine,merchant}); const totals = costTotals(filtered); const days = costByDay(filtered);
  const max = Math.max(0.000001,...days.map(d=>d.commercial.amount??0));
  const options = (key:'provider'|'engine'|'merchant') => [...new Set(rows.map(r=>r[key]))].sort();
  const selector = (label:string,value:string,set:(s:string)=>void,key:'provider'|'engine'|'merchant') => <label className="text-sm">{label}<select className={fieldClass} value={value} onChange={e=>set(e.target.value)}><option value="">Tous</option>{options(key).map(o=><option key={o}>{o}</option>)}</select></label>;
  return <section className="rounded-3xl border border-border bg-card p-4 space-y-4">
    <div className="flex items-center justify-between gap-2"><h2 className="text-lg font-bold">Cost Control Center</h2><button type="button" className="rounded-lg border border-border px-3 py-2 text-sm" disabled={refreshing} onClick={onRefresh}>{refreshing?'Actualisation…':'Actualiser'}</button></div>
    <p className="text-xs text-muted-foreground">Relevé UTC : {generatedAt}. Journaux partiels du pilote, pas une comptabilité exhaustive. Les dates de certains relevés cumulés sont approximatives.</p>
    <div className="grid grid-cols-2 gap-2"><label className="text-sm">Du (UTC)<input className={fieldClass} type="date" value={start} max={end} onChange={e=>setStart(e.target.value)}/></label><label className="text-sm">Au (UTC)<input className={fieldClass} type="date" value={end} min={start} max={today} onChange={e=>setEnd(e.target.value)}/></label>{selector('Fournisseur',provider,setProvider,'provider')}{selector('Moteur',engine,setEngine,'engine')}{selector('Enseigne',merchant,setMerchant,'merchant')}</div>
    <div className="grid grid-cols-2 gap-2">{[['Payé selon le journal',money(totals.paid.amount)+(totals.paid.unknown?' (partiel)':'')],['Tarif commercial',money(totals.commercial.amount)+(totals.commercial.unknown?' (partiel)':'')],['Opérations',String(totals.operations)],['Montants commerciaux inconnus',String(totals.commercial.unknown)],['Estimations',String(totals.estimated)],['Échecs',String(totals.failed)]].map(([label,value])=><div key={label} className="rounded-xl bg-muted p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="font-bold break-words">{value}</p></div>)}</div>
    <h3 className="font-semibold">Dépenses par jour — tarif commercial</h3>
    {!days.length && <p className="text-sm text-muted-foreground">Aucune opération disponible pour ces filtres.</p>}
    {days.map(d=><div key={d.day} className="space-y-1"><div className="flex justify-between text-xs"><span>{d.day}</span><span>{money(d.commercial.amount)}{d.commercial.unknown?` · ${d.commercial.unknown} inconnue(s)`:''}</span></div><div className="h-2 rounded bg-muted"><div className="h-2 rounded bg-primary" style={{width:`${(d.commercial.amount??0)/max*100}%`}}/></div></div>)}
    <p className="text-xs text-muted-foreground">Les crédits Build, Cloud, les factures IA et les commissions ne sont pas encore synchronisés. Aucun plafond fournisseur n'est modifié par cet écran.</p>
  </section>;
}
