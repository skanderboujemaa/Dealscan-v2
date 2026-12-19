// Local queue gate only; live dispatch remains prohibited. Never release reserved costs.
export type Task={watch_id:string; state:'queued'|'running'|'uncertain'|'done'|'cancelled'};
export function reconcileRevocation(tasks:readonly Task[],watchId:string):Task[]{
 return tasks.map(t=>({...t,state:t.watch_id===watchId&&t.state==='queued'?'cancelled':t.state}));
}
