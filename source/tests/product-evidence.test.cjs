const {test}=require('node:test');const assert=require('node:assert/strict');const {textEvidence,decideStatus}=require(process.env.DEALSCAN_IDENTITY_COMPILED);
test('repeated OCR description does not inflate evidence',()=>assert.deepEqual(textEvidence('EDAM EDAM',['Edam fromage']).matched,['EDAM']));
test('defensive duplicate evidence does not confirm',()=>assert.equal(decideStatus(true,['EDAM','EDAM']),'candidate'));
test('independent distinct tokens still confirm',()=>assert.equal(decideStatus(true,['EDAM','FROM']),'confirmed'));
test('contradictory quantity still rejects',()=>assert.equal(decideStatus(true,['EDAM','FROM'],false),'candidate'));
test('long distinct token behavior unchanged',()=>assert.equal(decideStatus(true,['NUTELLA','NUTELLA']),'confirmed'));
