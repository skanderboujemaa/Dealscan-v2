import { useState } from 'react';
import { costByDay, costTotals, filterCosts, type CostControlRow } from '@/lib/cost-control';
import { useLocale } from '@/hooks/use-locale';
import { intlLocale } from '@/lib/i18n';
const fieldClass = 'w-full rounded-lg border border-border bg-background p-2 text-sm';
export function CostControlCenter({ rows, generatedAt, onRefresh, refreshing }: { rows: CostControlRow[]; generatedAt: string; onRefresh:()=>void; refreshing:boolean }) {
  const { t, locale, code } = useLocale();
  const money = (n: number | null) => n === null ? t('cost.unknown') : new Intl.NumberFormat(intlLocale(locale),{style:'currency',currency:'CAD',maximumFractionDigits:4}).format(n);
  const today = generatedAt.slice(0,10);
  const [start,setStart] = useState(today.slice(0,7)+'-01');
  const [end,setEnd] = useState(today);
  const [provider,setProvider] = useState(''); const [engine,setEngine] = useState(''); const [merchant,setMerchant] = useState('');
  const filtered = filterCosts(rows,{start,end,provider,engine,merchant}); const totals = costTotals(filtered); const days = costByDay(filtered);
  const max = Math.max(0.000001,...days.map(d=>d.commercial.amount??0));
  const options = (key:'provider'|'engine'|'merchant') => [...new Set(rows.map(r=>r[key]))].sort();
  const selector = (label:string,value:string,set:(s:string)=>void,key:'provider'|'engine'|'merchant') => <label className="text-sm">{label}<select className={fieldClass} value={value} onChange={e=>set(e.target.value)}><option value="">{t('ccc.all')}</option>{options(key).map(o=><option key={o} value={o}>{code('cost.bucketKey',o)}</option>)}</select></label>;
  return <section className="rounded-3xl border border-border bg-card p-4 space-y-4">
    <div className="flex items-center justify-between gap-2"><h2 className="text-lg font-bold">{t('ccc.title')}</h2><button type="button" className="rounded-lg border border-border px-3 py-2 text-sm" disabled={refreshing} onClick={onRefresh}>{refreshing?t('ccc.refreshing'):t('ccc.refresh')}</button></div>
    <p className="text-xs text-muted-foreground">{t('ccc.snapshot',{at:generatedAt})}</p>
    <div className="grid grid-cols-2 gap-2"><label className="text-sm">{t('ccc.from')}<input className={fieldClass} type="date" value={start} max={end} onChange={e=>setStart(e.target.value)}/></label><label className="text-sm">{t('ccc.to')}<input className={fieldClass} type="date" value={end} min={start} max={today} onChange={e=>setEnd(e.target.value)}/></label>{selector(t('ccc.provider'),provider,setProvider,'provider')}{selector(t('ccc.engine'),engine,setEngine,'engine')}{selector(t('ccc.merchant'),merchant,setMerchant,'merchant')}</div>
    <div className="grid grid-cols-2 gap-2">{[[t('ccc.paid'),money(totals.paid.amount)+(totals.paid.unknown?t('ccc.partial'):'')],[t('ccc.commercial'),money(totals.commercial.amount)+(totals.commercial.unknown?t('ccc.partial'):'')],[t('ccc.operations'),String(totals.operations)],[t('ccc.unknownAmounts'),String(totals.commercial.unknown)],[t('ccc.estimates'),String(totals.estimated)],[t('ccc.failures'),String(totals.failed)]].map(([label,value])=><div key={label} className="rounded-xl bg-muted p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="font-bold break-words">{value}</p></div>)}</div>
    <h3 className="font-semibold">{t('ccc.dailyTitle')}</h3>
    {!days.length && <p className="text-sm text-muted-foreground">{t('ccc.empty')}</p>}
    {days.map(d=><div key={d.day} className="space-y-1"><div className="flex justify-between text-xs"><span>{d.day}</span><span>{money(d.commercial.amount)}{d.commercial.unknown?t('ccc.dayUnknown',{n:d.commercial.unknown}):''}</span></div><div className="h-2 rounded bg-muted"><div className="h-2 rounded bg-primary" style={{width:`${(d.commercial.amount??0)/max*100}%`}}/></div></div>)}
    <p className="text-xs text-muted-foreground">{t('ccc.footer')}</p>
  </section>;
}
