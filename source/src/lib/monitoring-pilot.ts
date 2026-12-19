/** Preview only: no billing or real surveillance. Server remains quota authority. */
export type PilotCandidate = { itemId: string; watchId: string; selectable: boolean; reserved: boolean; authorized?: boolean };
export type PilotState = { enabled: boolean; remaining: number | null; granted: number | null; candidates: PilotCandidate[] };
export const disabledPilot = (): PilotState => ({enabled:false, remaining:null, granted:null, candidates:[]});
export function pilotButton(state: PilotState | undefined, itemId: string, pending: boolean) {
  if (!state?.enabled) return null;
  const candidate = state.candidates.find(c => c.itemId === itemId);
  if (candidate?.authorized) return { label:'Autorisé (pilote)', disabled:true, watchId:candidate.watchId };
  if (candidate?.reserved && candidate.authorized === false && candidate.selectable) return { label:pending?'Vérification…':'Confirmer la surveillance', disabled:pending, watchId:candidate.watchId };
  if (candidate?.reserved) return { label:'Sélectionné (pilote)', disabled:true, watchId:candidate.watchId };
  if (!candidate?.selectable) return { label:'Surveillance indisponible', disabled:true, watchId:null };
  if (state.remaining === null) return { label:'Forfait non configuré', disabled:true, watchId:null };
  if (state.remaining <= 0) return { label:'Quota épuisé', disabled:true, watchId:null };
  return { label:pending?'Vérification…':'Surveiller', disabled:pending, watchId:candidate.watchId };
}
