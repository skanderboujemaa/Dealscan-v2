import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {parseLock,compareLocks} from './x31-lock.mjs';
const old=parseLock(fs.readFileSync(new URL('./bun-0030-3.lock',import.meta.url),'utf8'));
function candidate(){const n=structuredClone(old);n.workspaces[''].devDependencies.esbuild='0.28.2';const prev=n.packages.esbuild;n.packages.esbuild=n.packages['tsx/esbuild'];n.packages['drizzle-kit/esbuild']=prev;delete n.packages['tsx/esbuild'];return n;}
test('permits only relocation of already locked esbuild records',()=>assert.doesNotThrow(()=>compareLocks(old,candidate())));
test('rejects wrong root peer version',()=>{const n=candidate();n.packages.esbuild=old.packages.esbuild;assert.throws(()=>compareLocks(old,n))});
test('rejects unrelated dependency update',()=>{const n=candidate();n.packages.vite[0]='vite@9.0.0';assert.throws(()=>compareLocks(old,n),/non-esbuild/)});
test('rejects integrity mutation',()=>{const n=candidate();n.packages.esbuild[3]='sha512-fake';assert.throws(()=>compareLocks(old,n),/integrity/)});
test('rejects changed overrides',()=>{const n=candidate();n.overrides={};assert.throws(()=>compareLocks(old,n),/metadata/)});
