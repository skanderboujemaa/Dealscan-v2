import fs from 'node:fs';
import assert from 'node:assert/strict';
// Bun's text lock is JSONC. Preserve quoted strings when removing comments and trailing commas.
function read(file){
  let source=fs.readFileSync(file,'utf8');
  source=source.replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,m=>m.startsWith('"')?m:'');
  source=source.replace(/"(?:\\.|[^"\\])*"|,\s*(?=[}\]])/g,m=>m.startsWith('"')?m:'');
  const lock=JSON.parse(source); assert(lock.packages&&typeof lock.packages==='object');
  const map=new Map();
  for(const [key,value] of Object.entries(lock.packages)){
    assert(Array.isArray(value)&&typeof value[0]==='string',`unknown lock entry ${key}`);
    const spec=value[0]; const i=spec.lastIndexOf('@');
    // All existing package records use name@version; preserve unusual records verbatim.
    const name=i>0?spec.slice(0,i):key, version=i>0?spec.slice(i+1):spec;
    if(!map.has(name))map.set(name,new Set());map.get(name).add(version);
  }
  return map;
}
const [before,after]=process.argv.slice(2); assert(before&&after,'two lockfiles required');
const a=read(before),b=read(after);const unexpected=[];
for(const n of [...new Set([...a.keys(),...b.keys()])].sort()){
  const old=[...(a.get(n)||[])].sort().join(', '), next=[...(b.get(n)||[])].sort().join(', ');
  if(old===next)continue;
  console.log(`${n}: ${old||'(absent)'} -> ${next||'(absent)'}`);
  if(!['ws','semver','minimatch','esbuild','brace-expansion','@isaacs/nonrecursive-glob-match'].includes(n)&&!n.startsWith('@esbuild/'))unexpected.push(n);
}
assert.equal(unexpected.length,0,`unreviewed dependency changes: ${unexpected.join(', ')}`);
console.log('X301_LOCK_DIFF_PASS');
