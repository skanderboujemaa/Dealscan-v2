// Pure CAD arithmetic. BigInt never crosses JSON boundaries; return decimal strings.
const SCALE=1000000n;
function parse(value:unknown, places:number):bigint {
 if(typeof value!=='string'||value.length>40||!/^\d+(\.\d+)?$/.test(value)) throw Error('invalid decimal');
 const [whole,raw='']=value.split('.');const frac=raw.replace(/0+$/,'');
 if(frac.length>places)throw Error('excess precision');
 return BigInt(whole!)*10n**BigInt(places)+BigInt(frac.padEnd(places,'0')||'0');
}
export const cadToMicro=(v:unknown)=>parse(v,6).toString();
export const cadToCents=(v:unknown)=>parse(v,2).toString();
export function potential(input:{paidUnitCad:string;newUnitCad:string;quantity:string;paidLineCad:string;alreadyRefundedCad:string;currency:string;paidUnitBasis:string;newUnitBasis:string}) {
 if(input.currency!=='CAD')throw Error('unsupported currency');
 if(!['each','kg','lb','l'].includes(input.paidUnitBasis)||input.paidUnitBasis!==input.newUnitBasis)throw Error('incompatible unit basis');
 const paid=parse(input.paidUnitCad,6), next=parse(input.newUnitCad,6), qty=parse(input.quantity,6), line=parse(input.paidLineCad,2), refunded=parse(input.alreadyRefundedCad,2);
 if(qty===0n||paid===0n||next===0n||line===0n||refunded>line)throw Error('invalid purchase or unverified zero price');
 if(input.paidUnitBasis==='each'&&qty%SCALE!==0n)throw Error('fractional count');
 const denominator=SCALE*SCALE/100n;
 // Round each line once, half-up. Paid line must reconcile with paid rate and quantity;
 // discounts or inconsistent receipts require explicit upstream review.
 const rounded=(x:bigint)=>(x+denominator/2n)/denominator;
 if(rounded(paid*qty)!==line)throw Error('paid line mismatch');
 const gross=paid>next?rounded((paid-next)*qty):0n;
 const capped=gross>line?line:gross;
 return {potential_cents:(capped>refunded?capped-refunded:0n).toString(),gross_cents:capped.toString(),wallet_credit_cents:'0',requires_policy_check:true};
}
export function budget(capCad:string,usedCad:string,reservedCad:string,nextCad:string){
 const cap=parse(capCad,6),used=parse(usedCad,6),reserved=parse(reservedCad,6),next=parse(nextCad,6);
 if(cap>5000n||used+reserved>cap)throw Error('invalid budget');
 return {allowed:used+reserved+next<=cap,remaining_microcad:(cap-used-reserved).toString(),dispatch_allowed:false};
}
