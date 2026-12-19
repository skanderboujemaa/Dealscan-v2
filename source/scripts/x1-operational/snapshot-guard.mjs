import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const tables=['merchants','products','product_aliases','product_source_lookups','receipt_knowledge','receipts','receipt_analyses','receipt_items'];
const check=(condition,code)=>{if(!condition) throw new Error(code)};
const object=x=>x!==null && typeof x==='object' && !Array.isArray(x);
const uuid=x=>typeof x==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
export function validateSnapshot(s) {
  check(object(s),'SNAPSHOT_OBJECT_REQUIRED');
  check(Object.keys(s).length===tables.length && tables.every(t=>Array.isArray(s[t])),'EXACT_EIGHT_TABLES_REQUIRED');
  for(const t of tables) {
    const ids=new Set();
    for(const row of s[t]) {
      check(object(row)&&uuid(row.id),'INVALID_ROW_ID:'+t);
      check(!ids.has(row.id),'DUPLICATE_ROW_ID:'+t); ids.add(row.id);
    }
  }
  check(s.receipts.length===1 && s.receipt_analyses.length>=1 && s.merchants.length>=1,'SINGLE_RECEIPT_REQUIRED');
  const r=s.receipts[0], a=s.receipt_analyses[0], m=s.merchants[0];
  check(uuid(r.user_id)&&r.merchant_id===m.id,'RECEIPT_MERCHANT_OR_OWNER_MISMATCH');
  check(r.currency==='CAD' && Number(r.total_amount)===213.61,'WRONG_RECEIPT_TOTAL_OR_CURRENCY');
  check(s.receipt_analyses.every(x=>x.receipt_id===r.id&&x.user_id===r.user_id),'ANALYSIS_OWNER_MISMATCH');
  check(object(a.extracted)&&Array.isArray(a.extracted.lines)&&a.extracted.lines.length===70,'WRONG_EXTRACTED_LINE_COUNT');
  check(a.extracted.totals?.totalCents===21361,'WRONG_EXTRACTED_TOTAL');
  check(a.extracted.lines.every((x,i)=>object(x)&&x.lineNumber===i+1),'NON_SEQUENTIAL_EXTRACTED_LINES');
  const analysisIds=new Set(s.receipt_analyses.map(x=>x.id));
  check(s.receipt_items.length>0 && s.receipt_items.every(x=>x.receipt_id===r.id&&x.user_id===r.user_id&&analysisIds.has(x.analysis_id)),'ITEM_OWNER_OR_ANALYSIS_MISMATCH');
  check(s.receipt_items.some(x=>x.raw_description==='NUTELLA 725G'),'EXPECTED_REFERENCE_MISSING');
  check(s.products.length>0 && s.product_aliases.length>0 && s.receipt_knowledge.length>0,'MISSING_HISTORICAL_KNOWLEDGE');
  // This is a structural preflight, not PII certification or a passing historical test.
  return {status:'STRUCTURAL_PASS_ONLY',tables:tables.length,receiptCount:1,extractedLines:70,totalCents:21361,originalSixExecuted:false};
}
export function validateBytes(buf,expectedSha) {
  check(/^[a-f0-9]{64}$/.test(expectedSha),'REVIEWED_SHA256_REQUIRED');
  check(buf.length>0&&buf.length<=32*1024*1024,'SNAPSHOT_SIZE_INVALID');
  check(createHash('sha256').update(buf).digest('hex')===expectedSha,'SNAPSHOT_HASH_MISMATCH');
  let value;
  try {value=JSON.parse(buf.toString('utf8'));} catch {throw new Error('INVALID_JSON');}
  return validateSnapshot(value);
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const [file,hash]=process.argv.slice(2);
    check(file&&fs.statSync(file).isFile()&&fs.statSync(file).size<=32*1024*1024,'PRIVATE_FILE_REQUIRED');
    console.log(JSON.stringify(validateBytes(fs.readFileSync(file),hash)));
  } catch(error) {
    // No paths, raw content, identifiers or stack traces in outputs.
    const msg=String(error?.message??'');
    console.error(/^[A-Z_]+(?::[a-z_]+)?$/.test(msg)?msg:'SNAPSHOT_PREFLIGHT_FAILED');
    process.exitCode=1;
  }
}
