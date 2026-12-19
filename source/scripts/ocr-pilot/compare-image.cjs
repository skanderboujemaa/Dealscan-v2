// Usage: node scripts/ocr-pilot/compare-image.cjs original.jpg candidate.jpg
// Offline only. Creates a separate file exclusively; never overwrites original.
const fs=require('node:fs/promises');
const sharp=require('sharp');
const {prepareCandidate}=require('./image-preprocess.cjs');
(async()=>{
 const [input,output]=process.argv.slice(2);
 if(!input||!output) throw new Error('Specify input and new output JPEG path');
 const original=await fs.readFile(input);
 const result=await prepareCandidate(original,sharp);
 if(result.changed) await fs.writeFile(output,result.bytes,{flag:'wx',mode:0o600});
 console.log(JSON.stringify({changed:result.changed,reason:result.reason,originalBytes:original.length,candidateBytes:result.bytes.length,width:result.width,height:result.height}));
})().catch(e=>{console.error(e.message);process.exitCode=1;});
