import {cadToCents,potential} from './money';
// Experimental only: exact net line must be verified, and merchant policy must explicitly permit discount treatment.
export function netPotential(input:Parameters<typeof potential>[0] & {discountCad:string; discountVerified:boolean; policyAllowsNet:boolean}) {
 if(input.discountVerified!==true || input.policyAllowsNet!==true) throw Error('discount review required');
 const net=BigInt(cadToCents(input.paidLineCad)), discount=BigInt(cadToCents(input.discountCad));
 const gross=net+discount;
 const cad=(v:bigint)=>`${v/100n}.${(v%100n).toString().padStart(2,'0')}`;
 const prior=BigInt(cadToCents(input.alreadyRefundedCad));
 if(prior>net)throw Error('refund exceeds net paid');
 // Verify the original gross line and unit basis through existing validator.
 potential({...input,paidLineCad:cad(gross),alreadyRefundedCad:'0'});
 // Round new line independently using existing validator's precision, not rounded difference.
 const scaled=(v:string)=>{if(!/^\d+(\.\d+)?$/.test(v)||v.length>40)throw Error('decimal');const [w,f='']=v.split('.');if(f.replace(/0+$/,'').length>6)throw Error('precision');return BigInt(w!)*1000000n+BigInt(f.slice(0,6).padEnd(6,'0'));};
 const next=(scaled(input.newUnitCad)*scaled(input.quantity)+5000000000n)/10000000000n;
 const amount=net-next-prior;
 return {potential_cents:(amount>0n?amount:0n).toString(),requires_policy_check:true,wallet_credit_cents:'0',dispatch_allowed:false};
}
