// @ts-nocheck — tests PE-09 fournis en JavaScript, convertis vers Vitest sans réécriture.
import {test} from 'vitest'; import a from 'node:assert/strict'; import {netPotential as p} from '@/lib/dealscan-pe/net-money';
const x={paidUnitCad:'20',newUnitCad:'15',quantity:'2',paidLineCad:'34',alreadyRefundedCad:'0',currency:'CAD',paidUnitBasis:'each',newUnitBasis:'each',discountCad:'6',discountVerified:true,policyAllowsNet:true};
test('net discount',()=>a.equal(p(x).potential_cents,'400'));
test('prior refund',()=>a.equal(p({...x,alreadyRefundedCad:'3'}).potential_cents,'100'));
test('unverified discount',()=>a.throws(()=>p({...x,discountVerified:false})));
test('policy unknown',()=>a.throws(()=>p({...x,policyAllowsNet:false})));
test('gross mismatch',()=>a.throws(()=>p({...x,discountCad:'5'})));
test('unit unknown',()=>a.throws(()=>p({...x,paidUnitBasis:'unknown'})));
test('no wallet credit',()=>a.equal(p(x).wallet_credit_cents,'0'));
