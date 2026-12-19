import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const targets=['ws','semver','minimatch','esbuild'];
const required={ws:['8.23.0'],semver:['6.3.2','7.8.6'],minimatch:['11.0.10'],esbuild:['0.25.12']};
export function inventory(root){
  const base=fs.realpathSync(root), seen=new Set(), records=[];
  function walk(dir){
    const real=fs.realpathSync(dir);
    if(seen.has(real)) return; seen.add(real);
    const manifest=path.join(real,'package.json');
    if(fs.existsSync(manifest)){
      const {name,version,dependencies,optionalDependencies,peerDependencies}=JSON.parse(fs.readFileSync(manifest,'utf8'));
      if(targets.includes(name)) records.push({name,version,path:path.relative(base,real),realpath:real});
      // Also inventory the consumers' effective resolution, including nested dependency paths.
      const req=createRequire(manifest);
      for(const [n,range] of Object.entries({...peerDependencies,...optionalDependencies,...dependencies})){
        if(!targets.includes(n)) continue;
        try{
          const resolved=req.resolve(`${n}/package.json`);
          const actual=JSON.parse(fs.readFileSync(resolved,'utf8'));
          records.push({name:actual.name,version:actual.version,path:path.relative(base,path.dirname(resolved)),realpath:path.dirname(resolved),consumer:name,range});
        }catch(e){
          // Optional/peer packages can legitimately be absent. The directory walk still checks all installed copies.
          if(!['MODULE_NOT_FOUND','ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(e.code)) throw e;
          records.push({consumer:name,dependency:n,range,resolutionError:e.code});
        }
      }
    }
    for(const item of fs.readdirSync(real,{withFileTypes:true})){
      const next=path.join(real,item.name);
      if(item.isDirectory()) walk(next);
      else if(item.isSymbolicLink()){
        let stat; try{stat=fs.statSync(next);}catch(e){if(e.code==='ENOENT')continue;throw e;}
        if(stat.isDirectory()) walk(next);
      }
    }
  }
  walk(base);return records;
}
export function vulnerable(n,v){
  const m=/^(\d+)\.(\d+)\.(\d+)$/.exec(v??'');
  if(!m)return true;
  const [a,b,c]=m.slice(1).map(Number);
  return (n==='ws'&&(a<5||a===5&&(b<2||b===2&&c<8)||a===6&&(b<2||b===2&&c<7)||a===7&&(b<5||b===5&&c<14)||a===8&&b<23))||(n==='semver'&&(a<5||a===5&&(b<7||b===7&&c<3)||a===6&&(b<3||b===3&&c<2)||a===7&&(b<8||b===8&&c<6)))||(n==='minimatch'&&a===11&&b===0&&c>=6&&c<=9)||(n==='esbuild'&&a===0&&b<=24);
}
export function violations(records){
  const issues=[];
  for(const [name,versions] of Object.entries(required))for(const version of versions)if(!records.some(r=>r.name===name&&r.version===version&&!r.consumer))issues.push(`missing patched ${name}@${version}`);
  for(const r of records)if(targets.includes(r.name)&&vulnerable(r.name,r.version))issues.push(`vulnerable installed ${r.name}@${r.version} at ${r.realpath}${r.consumer?' consumed by '+r.consumer:''}`);
  return [...new Set(issues)];
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const records=inventory('node_modules');
  for(const r of records)console.log(JSON.stringify(r));
  const issues=violations(records);
  for(const issue of issues)console.error(issue);
  assert.equal(issues.length,0,'dependency inventory failed; see physical paths above');
  // Exercise the actual nested esbuild path used by Drizzle's legacy loader.
  const fromDrizzle=createRequire(path.resolve('node_modules/drizzle-kit/package.json'));
  const fromLoader=createRequire(fromDrizzle.resolve('@esbuild-kit/esm-loader'));
  const fromCore=createRequire(fromLoader.resolve('@esbuild-kit/core-utils'));
  const engine=fromCore('esbuild');
  assert.equal(engine.version,'0.25.12');
  assert.match(engine.transformSync('const x: number = 1',{loader:'ts'}).code,/const x = 1/);
  console.log('X302_DEPENDENCY_VERSIONS_PASS');
}
