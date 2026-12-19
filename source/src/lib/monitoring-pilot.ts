/** Preview only: no billing or real surveillance. Server remains quota authority. */
export type PilotCandidate = { itemId: string; watchId: string; selectable: boolean; reserved: boolean; authorized?: boolean };
export type PilotState = { enabled: boolean; remaining: number | null; granted: number | null; candidates: PilotCandidate[] };
export const disabledPilot = (): PilotState => ({enabled:false, remaining:null, granted:null, candidates:[]});
export function pilotButton(state: PilotState | undefined, itemId: string, pending: boolean) {
  if (!state?.enabled) return null;
  const candidate = state.candidates.find(c => c.itemId === itemId);
  if (candidate?.authorized) return { code:'authorized' as const, label:'Autorisé (pilote)', disabled:true, watchId:candidate.watchId };
  if (candidate?.reserved && candidate.authorized === false && candidate.selectable) return { code:pending?'checking' as const:'confirm' as const, label:pending?'Vérification…':'Confirmer la surveillance', disabled:pending, watchId:candidate.watchId };
  if (candidate?.reserved) return { code:'selected' as const, label:'Sélectionné (pilote)', disabled:true, watchId:candidate.watchId };
  if (!candidate?.selectable) return { code:'unavailable' as const, label:'Surveillance indisponible', disabled:true, watchId:null };
  if (state.remaining === null) return { code:'notConfigured' as const, label:'Forfait non configuré', disabled:true, watchId:null };
  if (state.remaining <= 0) return { code:'exhausted' as const, label:'Quota épuisé', disabled:true, watchId:null };
  return { code:pending?'checking' as const:'watch' as const, label:pending?'Vérification…':'Surveiller', disabled:pending, watchId:candidate.watchId };
}
