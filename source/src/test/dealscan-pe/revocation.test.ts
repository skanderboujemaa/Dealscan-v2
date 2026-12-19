// @ts-nocheck — tests PE-09 fournis en JavaScript, convertis vers Vitest sans réécriture.
import { test } from 'vitest';import a from 'node:assert/strict';import {reconcileRevocation as r} from '@/lib/dealscan-pe/revocation';;
for(const state of ['queued','running','uncertain','done','cancelled'])test('revocation '+state,()=>a.equal(r([{watch_id:'a',state}],'a')[0].state,state==='queued'?'cancelled':state));
test('other watch unchanged',()=>a.equal(r([{watch_id:'b',state:'queued'}],'a')[0].state,'queued'));
test('idempotent',()=>{const t=[{watch_id:'a',state:'queued'}];a.deepEqual(r(r(t,'a'),'a'),r(t,'a'));a.equal(t[0].state,'queued')});
