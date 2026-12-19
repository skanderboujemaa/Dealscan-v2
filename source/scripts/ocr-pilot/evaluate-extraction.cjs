// Offline evaluator. Inputs: manually verified reference and candidate in ReceiptExtraction format.
// No personal text, identifiers or monetary values are emitted; only counts and flags.
const fs = require('node:fs');
const fields = ['kind','description','merchantReference','upc','ean','sku','quantity','unitPriceCents','totalPriceCents'];
const kinds = new Set(['product','discount','coupon','tax','deposit','return','subtotal','total','other']);
const totals = ['subtotalCents','discountCents','couponCents','taxCents','depositCents','returnCents','totalCents'];
const nullableText = v => v === null || typeof v === 'string';
const money = v => v === null || (Number.isSafeInteger(v) && Math.abs(v)<=100000000);
function check(input) {
  if (!input || typeof input.rawText !== 'string' || !input.rawText.trim() || input.rawText.length>1000000 || !Array.isArray(input.lines) || !input.lines.length || input.lines.length>2000 || !input.totals || !input.merchant || !input.purchase || !Array.isArray(input.warnings) || input.warnings.some(x=>typeof x!=='string')) throw Error('Invalid extraction envelope');
  for(const k of ['name','country','region','storeNumber']) if(!nullableText(input.merchant[k])) throw Error('Invalid merchant field');
  for(const k of ['date','time','transactionNumber','currency']) if(!nullableText(input.purchase[k])) throw Error('Invalid purchase field');
  input.lines.forEach((l,i)=>{
    if(!l || l.lineNumber!==i+1 || !kinds.has(l.kind) || typeof l.description!=='string' || !l.description.trim() || !['merchantReference','upc','ean','sku'].every(k=>nullableText(l[k])) || !money(l.unitPriceCents) || l.unitPriceCents<0 || !money(l.totalPriceCents) || !(l.quantity===null || (typeof l.quantity==='number' && Number.isFinite(l.quantity) && l.quantity>0 && l.quantity<=100000))) throw Error('Invalid line or nonconsecutive numbering');
  });
  if(!totals.every(k=>money(input.totals[k]))) throw Error('Invalid totals');
}
function evaluate(reference,candidate) {
  check(reference);check(candidate);
  const counts=Object.fromEntries(fields.map(k=>[k,{expected:0,exact:0,unexpected:0}]));
  let exactLines=0,missingPositions=0,extraPositions=0;
  for(let i=0;i<Math.max(reference.lines.length,candidate.lines.length);i++){
    const r=reference.lines[i],c=candidate.lines[i];
    if(!r)extraPositions++; if(!c)missingPositions++;
    if(r&&c&&fields.every(k=>r[k]===c[k]))exactLines++;
    for(const k of fields){if(r&&r[k]!==null){counts[k].expected++;if(c&&r[k]===c[k])counts[k].exact++;}else if(c&&c[k]!==null)counts[k].unexpected++;}
  }
  const totalFields=Object.fromEntries(totals.map(k=>[k,reference.totals[k]===null?(candidate.totals[k]===null?'unavailable':'unexpected'):candidate.totals[k]===reference.totals[k]?'exact':'different']));
  const metadata=Object.fromEntries(['merchant','purchase'].map(group=>[group,Object.keys(reference[group]).filter(k=>['name','country','region','storeNumber','date','time','transactionNumber','currency'].includes(k)).every(k=>reference[group][k]===candidate[group][k])]));
  const exactStructure=exactLines===reference.lines.length&&extraPositions===0&&missingPositions===0;
  return {alignment:'strict position; no inferred line matching',referenceLines:reference.lines.length,candidateLines:candidate.lines.length,exactLines,missingPositions,extraPositions,fields:counts,totals:totalFields,metadataExact:metadata,declaredTotalExact:totalFields.totalCents==='exact',allComparedFieldsExact:exactStructure&&Object.values(totalFields).every(v=>v==='exact'||v==='unavailable')&&Object.values(metadata).every(Boolean),candidateWarningCount:candidate.warnings.length,productionApproval:false};
}
module.exports={evaluate};
if(require.main===module){try{if(process.argv.length!==4)throw Error('Usage: node evaluate-extraction.cjs reference.json candidate.json');const read=p=>{if(fs.statSync(p).size>8*1024*1024)throw Error('Input too large');return JSON.parse(fs.readFileSync(p,'utf8'));};console.log(JSON.stringify(evaluate(read(process.argv[2]),read(process.argv[3])),null,2));}catch(e){console.error('Evaluation refused: invalid input or unreadable file.');process.exitCode=1;}}
