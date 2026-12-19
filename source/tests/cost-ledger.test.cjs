const { test } = require('node:test');
const assert = require('node:assert/strict');
const {buildLedger} = require(process.env.DEALSCAN_TEST_COMPILED || '/tmp/dsre02-compiled/cost-engine.js');
const base = {id:'r1',userId:'u1',merchant:'walmart.ca',at:'2026-12-14T00:00:00Z',fileSize:10,aiCalls:1,ocrMs:100,ocrReused:false,aliasReused:0};
const ledger = r => buildLedger({lookups:[],tasks:[],receipts:[{...base,...r}],beneficiaries:[],merchantOf:()=>null,pricing:null}).find(x=>x.operation==='ticket_read');
for(const [name,fields] of [['lecture initiale',{}],['reprise après appel payant',{ocrReused:true}],['compteur absent',{aiCalls:null}],['compteur zéro non prouvé',{aiCalls:0}]]) test(name,()=>{const x=ledger(fields);assert.equal(x.credits,null);assert.equal(x.paidCad,null);assert.equal(x.commercialCad,null);assert.equal(x.status,'unknown');});
