import test from 'node:test'; import assert from 'node:assert';
import {chunkPlan,rarestFirst,Bitmap,availabilityFromPeers,CHUNK_SIZE} from './chunks.mjs';
test('chunkPlan splits 600KB into 3 chunks',()=>{const p=chunkPlan(600*1024);assert.equal(p.length,3);assert.equal(p[2].size,600*1024-2*CHUNK_SIZE);});
test('chunkPlan empty file',()=>assert.equal(chunkPlan(0).length,0));
test('rarestFirst picks scarcest chunk first',()=>assert.deepEqual(rarestFirst([0,1,2],new Map([[0,5],[1,2],[2,1]])),[2,1,0]));
test('bitmap resume roundtrip',()=>{const b=new Bitmap(10);b.set(0);b.set(9);const r=Bitmap.deserialize(b.serialize(),10);
 assert.deepEqual(r.missing(),[1,2,3,4,5,6,7,8]);assert.equal(r.complete(),false);});
test('availability counts holders',()=>{const m=availabilityFromPeers([{haveChunks:[0,1]},{haveChunks:[0]}]);assert.equal(m.get(0),2);assert.equal(m.get(1),1);});
