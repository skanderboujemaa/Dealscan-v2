import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const oldHash='d4f0f57fc44f3fca839adaacabd2bf4e630512d0b8a6d6ac87492d4c34799a31';
export const parseLock=s=>JSON.parse(s.replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,m=>m.startsWith('"')?m:'').replace(/"(?:\\.|[^"\\])*"|,\s*(?=[}\]])/g,m=>m.startsWith('"')?m:''));
const isEsbuild=spec=>typeof spec==='string'&&/^(?:esbuild|@esbuild\/[^@]+)@/.test(spec);
export function compareLocks(old,next){
  const expected=structuredClone(old); expected.workspaces[''].devDependencies.esbuild='0.28.2';
  const {packages:a,...am}=expected,{packages:b,...bm}=next;
  assert.deepEqual(bm,am,'unexpected lock metadata or workspace dependency change');
  const other=p=>Object.fromEntries(Object.entries(p).filter(([,v])=>!isEsbuild(v[0])));
  assert.deepEqual(other(b),other(a),'non-esbuild package records changed');
  const records=p=>[...new Set(Object.values(p).filter(v=>isEsbuild(v[0])).map(v=>JSON.stringify(v)))].sort();
  assert.deepEqual(records(b),records(a),'esbuild package versions, integrity or metadata changed');
  assert.equal(b.esbuild?.[0],'esbuild@0.28.2','root esbuild must satisfy Vite');
}
// Git on Windows (core.autocrlf) may check text files out with CRLF: hash the LF form so the same content passes.
// Only CRLF pairs are folded; any other byte change still alters the digest.
export const lockDigest=buf=>createHash('sha256').update(Buffer.from(buf).toString('latin1').replace(/\r\n/g,'\n'),'latin1').digest('hex');
export const HISTORICAL_LOCK_SHA256=oldHash;
export function validateLock(root){
  const old=fs.readFileSync(path.join(root,'scripts/x1-release/bun-0030-3.lock'));
  assert.equal(lockDigest(old),oldHash,'historical lock altered');
  const current=fs.readFileSync(path.join(root,'bun.lock'));
  compareLocks(parseLock(old.toString()),parseLock(current.toString()));
  return createHash('sha256').update(current).digest('hex');
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) console.log('X31_LOCK_PASS '+validateLock(process.cwd()));
