import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {validateLock} from './x31-lock.mjs';
const digest=b=>createHash('sha256').update(b).digest('hex');
const readPkg=p=>JSON.parse(fs.readFileSync(path.join(p,'package.json'),'utf8'));
function realDir(p){assert(fs.lstatSync(p).isDirectory(),`not a physical directory: ${p}`);assert.equal(fs.realpathSync(p),p,`unexpected symlink in ${p}`);return p;}
export function tree(dir){
  const files={};
  function scan(p){for(const e of fs.readdirSync(p,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const f=path.join(p,e.name);if(e.isDirectory())scan(f);else{assert(e.isFile(),`non-regular file: ${f}`);files[path.relative(dir,f)]=digest(fs.readFileSync(f));}}}
  scan(dir);return files;
}
export function replaceBundle(root){
  root=fs.realpathSync(root);
  const nm=realDir(path.join(root,'node_modules'));
  const vendor=realDir(path.join(nm,'nf3'));
  assert.deepEqual([readPkg(vendor).name,readPkg(vendor).version],['nf3','0.3.23']);
  const parent=realDir(path.join(vendor,'dist','node_modules'));
  const dst=realDir(path.join(parent,'semver'));
  const src=realDir(path.join(nm,'@typescript-eslint','typescript-estree','node_modules','semver'));
  assert.deepEqual([readPkg(src).name,readPkg(src).version],['semver','7.8.6']);
  const old=readPkg(dst);assert.equal(old.name,'semver');assert(['7.8.5','7.8.6'].includes(old.version),'unexpected bundled version; manual review required');
  const expected=tree(src), before=tree(dst);
  const requireFromVendor=createRequire(path.join(vendor,'dist','__x303_check.cjs'));
  function verify(){assert.deepEqual(tree(dst),expected,'bundled bytes differ from frozen source');assert.equal(requireFromVendor.resolve('semver/package.json'),path.join(dst,'package.json'));}
  if(old.version==='7.8.6'){verify();return {status:'already-correct',before:old.version,after:old.version,files:Object.keys(expected).length,digest:digest(JSON.stringify(expected))};}
  // Never silently discard a customized JS entry point not present in the fixed package.
  for(const f of Object.keys(before))if(/\.(?:[cm]?js|json)$/.test(f))assert(Object.hasOwn(expected,f),`bundled entry absent from fixed package: ${f}`);
  const temp=fs.mkdtempSync(path.join(parent,'.x303-'));
  const stage=path.join(temp,'replacement'), backup=path.join(temp,'original');
  let moved=false,installed=false;
  try{
    fs.cpSync(src,stage,{recursive:true,errorOnExist:true,force:false});
    assert.deepEqual(tree(stage),expected);
    fs.renameSync(dst,backup);moved=true;
    fs.renameSync(stage,dst);installed=true;
    verify();
    fs.rmSync(temp,{recursive:true,force:true});
  }catch(err){
    if(installed)fs.rmSync(dst,{recursive:true,force:true});
    if(moved)fs.renameSync(backup,dst);
    fs.rmSync(temp,{recursive:true,force:true});throw err;
  }
  return {status:'replaced',before:old.version,after:'7.8.6',files:Object.keys(expected).length,digest:digest(JSON.stringify(expected))};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
  validateLock(root);
  console.log(JSON.stringify(replaceBundle(root)));
  console.log('X303_NF3_BUNDLE_PASS');
}
