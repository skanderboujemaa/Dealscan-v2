import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {validateSnapshot,validateBytes} from './snapshot-guard.mjs';
// Pure, deliberately incomplete structural test object; NOT a receipt fixture.
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
function shape(){
 const r={id:id(1),user_id:id(2),merchant_id:id(3),currency:'CAD',total_amount:'213.61'};
 return {merchants:[{id:id(3)}],products:[{id:id(4)}],product_aliases:[{id:id(5)}],product_source_lookups:[],receipt_knowledge:[{id:id(6)}],receipts:[r],receipt_analyses:[{id:id(7),user_id:r.user_id,receipt_id:r.id,extracted:{lines:Array.from({length:70},(_,i)=>({lineNumber:i+1})),totals:{totalCents:21361}}}],receipt_items:[{id:id(8),receipt_id:r.id,user_id:r.user_id,analysis_id:id(7),raw_description:'NUTELLA 725G'}]};
}
const bytes=x=>Buffer.from(JSON.stringify(x));const hash=b=>createHash('sha256').update(b).digest('hex');
test('structural pass cannot mark real tests executed',()=>{const r=validateSnapshot(shape());assert.equal(r.originalSixExecuted,false);assert.equal(r.status,'STRUCTURAL_PASS_ONLY')});
test('reject missing table',()=>{const s=shape();delete s.receipt_knowledge;assert.throws(()=>validateSnapshot(s),/EXACT_EIGHT/)});
test('reject extra table',()=>{const s=shape();s.users=[];assert.throws(()=>validateSnapshot(s),/EXACT_EIGHT/)});
test('reject duplicate row id',()=>{const s=shape();s.products.push(s.products[0]);assert.throws(()=>validateSnapshot(s),/DUPLICATE/)});
test('reject wrong line count',()=>{const s=shape();s.receipt_analyses[0].extracted.lines.pop();assert.throws(()=>validateSnapshot(s),/WRONG_EXTRACTED_LINE_COUNT/)});
test('reject wrong total',()=>{const s=shape();s.receipts[0].total_amount=213.62;assert.throws(()=>validateSnapshot(s),/WRONG_RECEIPT_TOTAL/)});
test('reject wrong extracted total',()=>{const s=shape();s.receipt_analyses[0].extracted.totals.totalCents=21360;assert.throws(()=>validateSnapshot(s),/WRONG_EXTRACTED_TOTAL/)});
test('reject duplicate line number',()=>{const s=shape();s.receipt_analyses[0].extracted.lines[1].lineNumber=1;assert.throws(()=>validateSnapshot(s),/NON_SEQUENTIAL/)});
test('reject unrelated user',()=>{const s=shape();s.receipt_items[0].user_id=id(99);assert.throws(()=>validateSnapshot(s),/ITEM_OWNER/)});
test('reject extra receipt',()=>{const s=shape();s.receipts.push({...s.receipts[0],id:id(99)});assert.throws(()=>validateSnapshot(s),/SINGLE_RECEIPT/)});
test('reject absent target product',()=>{const s=shape();s.receipt_items[0].raw_description='OTHER';assert.throws(()=>validateSnapshot(s),/EXPECTED_REFERENCE/)});
test('reject wrong digest before parsing',()=>assert.throws(()=>validateBytes(bytes(shape()),'a'.repeat(64)),/HASH_MISMATCH/));
test('reject absent review digest',()=>assert.throws(()=>validateBytes(bytes(shape()),''),/REVIEWED_SHA256/));
test('reject invalid JSON without printing values',()=>{const b=Buffer.from('unparseable');assert.throws(()=>validateBytes(b,hash(b)),/INVALID_JSON/)});
test('validated bytes still do not establish authenticity',()=>{const b=bytes(shape());assert.equal(validateBytes(b,hash(b)).originalSixExecuted,false)});
