import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
const manifest=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const req=createRequire(path.resolve('node_modules/nf3/dist/__x303_check.cjs'));
assert.equal(req('semver/package.json').version,'7.8.6');
const semver=req('semver');
assert(semver.satisfies('1.2.3','^1.0.0'));assert(!semver.satisfies('2.0.0','^1.0.0'));assert.equal(semver.validRange('~1.2.3'),'>=1.2.3 <1.3.0-0');
const nf3=await import('nf3');assert.equal(typeof nf3.traceNodeModules,'function');
function exercise(p,expected,exception=false){
 const m=manifest(p),from=createRequire(p),e=from('esbuild');
 const range=m.dependencies?.esbuild??m.peerDependencies?.esbuild??m.optionalDependencies?.esbuild;
 const inRange=typeof range==='string'&&semver.satisfies(e.version,range);
 assert.equal(e.version,expected,`${m.name} unexpected esbuild`);
 if(exception){assert.equal(m.name,'@esbuild-kit/core-utils');assert.equal(m.version,'3.3.2');assert.equal(range,'~0.18.20');assert.equal(inRange,false);}
 else assert.equal(inRange,true,`${m.name}: out-of-range esbuild`);
 assert.match(e.transformSync('const x: number = 1',{loader:'ts',sourcemap:true}).code,/const x = 1/);
 console.log(JSON.stringify({consumer:m.name,esbuild:e.version,declared:range,inRange,exception,transform:'pass'}));
}
for(const [c,v] of [['vite','0.28.2'],['tsx','0.28.2'],['drizzle-kit','0.25.12']])exercise(path.resolve('node_modules',c,'package.json'),v);
const fromDrizzle=createRequire(path.resolve('node_modules/drizzle-kit/package.json'));
const fromLoader=createRequire(fromDrizzle.resolve('@esbuild-kit/esm-loader'));
let coreDir=path.dirname(fromLoader.resolve('@esbuild-kit/core-utils'));
while(!fs.existsSync(path.join(coreDir,'package.json'))){const parent=path.dirname(coreDir);assert.notEqual(parent,coreDir);coreDir=parent;}
const coreManifest=path.join(coreDir,'package.json');
exercise(coreManifest,'0.25.12',true);
// Generate SQL offline using actual Drizzle CLI and TS schema; never migrate or push.
const dir=fs.mkdtempSync(path.resolve('.x31-drizzle-'));
try{
 fs.writeFileSync(path.join(dir,'schema.ts'),`import { pgTable, integer } from 'drizzle-orm/pg-core';\nexport const lab = pgTable('x31_smoke_only',{id:integer('id').primaryKey()});\n`);
 fs.writeFileSync(path.join(dir,'config.ts'),`import { defineConfig } from 'drizzle-kit';\nexport default defineConfig({dialect:'postgresql',schema:${JSON.stringify(path.join(dir,'schema.ts'))},out:${JSON.stringify(path.join(dir,'out'))}});\n`);
 const env={PATH:process.env.PATH,HOME:process.env.HOME,CI:'true',NO_COLOR:'1'};
 const run=spawnSync(path.resolve('node_modules/.bin/drizzle-kit'),['generate','--config',path.join(dir,'config.ts')],{encoding:'utf8',env,timeout:60000});
 console.log(run.stdout??'');console.log(run.stderr??'');assert.ifError(run.error);assert.equal(run.status,0,'offline Drizzle generation failed');
 const files=fs.readdirSync(path.join(dir,'out')).filter(n=>n.endsWith('.sql'));assert.equal(files.length,1);assert.match(fs.readFileSync(path.join(dir,'out',files[0]),'utf8'),/CREATE TABLE "x31_smoke_only"/i);
 console.log('X31_DRIZZLE_GENERATE_PASS');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
console.log('X31_TOOLCHAIN_PASS; LEGACY_CORE_UTILS_RANGE_EXCEPTION=true');
