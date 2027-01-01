import test from 'node:test'; import assert from 'node:assert';
import {chunkPlan,rarestFirst,Bitmap,availabilityFromPeers,CHUNK_SIZE,validateRoom,ROOM_CODE_RE,formatBytes} from './chunks.mjs';
import {iceServersFromEnv,FRAME_SIZE} from './peer.mjs';
test('chunkPlan splits 600KB into 3 chunks',()=>{const p=chunkPlan(600*1024);assert.equal(p.length,3);assert.equal(p[2].size,600*1024-2*CHUNK_SIZE);});
test('chunkPlan empty file',()=>assert.equal(chunkPlan(0).length,0));
test('rarestFirst picks scarcest chunk first',()=>assert.deepEqual(rarestFirst([0,1,2],new Map([[0,5],[1,2],[2,1]])),[2,1,0]));
test('bitmap resume roundtrip',()=>{const b=new Bitmap(10);b.set(0);b.set(9);const r=Bitmap.deserialize(b.serialize(),10);
 assert.deepEqual(r.missing(),[1,2,3,4,5,6,7,8]);assert.equal(r.complete(),false);});
test('bitmap deserialize tolerates length mismatch',()=>{const b=new Bitmap(4);b.set(1);
 const r=Bitmap.deserialize(b.serialize(),16);assert.equal(r.has(1),true);assert.equal(r.n,16);});
test('availability counts holders and tolerates undefined peers',()=>{
 assert.equal(availabilityFromPeers(undefined).size,0);
 const m=availabilityFromPeers([{haveChunks:[0,1]},{haveChunks:[0]}]);assert.equal(m.get(0),2);assert.equal(m.get(1),1);});
const H='a'.repeat(64);
test('validateRoom rejects error body (old .find crash)',()=>{
 assert.match(validateRoom({error:'Room not found or expired: X'}),/not found/);
 assert.ok(validateRoom(null)); assert.ok(validateRoom({roomId:'ABC'}));});
test('validateRoom accepts valid + empty-file manifest',()=>{
 assert.equal(validateRoom({roomId:'ABC123',peers:[],manifest:{name:'a.bin',size:4,fileSha256:H,chunks:[{index:0,size:4,sha256:H}]}}),null);
 assert.equal(validateRoom({roomId:'ABC123',peers:[],manifest:{name:'empty',size:0,fileSha256:H,chunks:[]}}),null);
 assert.ok(validateRoom({roomId:'ABC123',peers:[],manifest:{name:'a',size:9,fileSha256:H,chunks:[{index:0,size:4,sha256:H}]}}));});
test('room code regex',()=>{assert.ok(ROOM_CODE_RE.test('66E291C3AB'));assert.ok(!ROOM_CODE_RE.test(''));assert.ok(!ROOM_CODE_RE.test('a b!'));});
test('ice servers: STUN default, TURN only from env',()=>{
 assert.equal(iceServersFromEnv({}).length,1);
 const s=iceServersFromEnv({VITE_TURN_URL:'turn:t.example:3478',VITE_TURN_USERNAME:'u',VITE_TURN_CREDENTIAL:'c'});
 assert.equal(s.length,2);assert.equal(s[1].username,'u');});
test('frame size within browser limits',()=>assert.ok(FRAME_SIZE<=16*1024));
test('formatBytes',()=>{assert.equal(formatBytes(512),'512 B');assert.equal(formatBytes(1536),'1.5 KB');});

test('only inert types may be opened on our origin', async () => {
  const { openableType } = await import('./chunks.mjs');
  for (const t of ['text/html', 'TEXT/HTML; charset=utf-8', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', 'application/javascript', '', undefined]) assert.equal(openableType(t), null, String(t));
  assert.equal(openableType('Application/PDF'), 'application/pdf'); assert.equal(openableType('image/png'), 'image/png');
});

test('assignChunks: rarest first, only to holders, balanced, within window', async () => {
  const { assignChunks } = await import('./chunks.mjs');
  const mkl = (link, have, load = 0) => ({ link, load, has: i => have.includes(i) });
  const out = assignChunks([0, 1, 2, 3, 9], [mkl('full', [0, 1, 2, 3]), mkl('part', [0, 1])], 2);
  assert.deepEqual(out, [[2, 'full'], [3, 'full'], [0, 'part'], [1, 'part']]); // 9: nobody has it
  assert.deepEqual(assignChunks([0], [mkl('busy', [0], 2)], 2), []);
});
test('expireResume removes old and legacy entries, keeps history and fresh ones', async () => {
  const { expireResume } = await import('./chunks.mjs');
  const m = new Map([['peerfile:history', '[]'], ['peerfile:legacy-id', 'AA=='], ['peerfile:resume:old', '1|AA=='], ['peerfile:resume:new', '99999999|AA=='], ['other', 'x']]);
  const store = { get length() { return m.size; }, key: i => [...m.keys()][i], getItem: k => m.get(k), removeItem: k => m.delete(k) };
  assert.deepEqual([...expireResume(100000000, store)], ['new']);
  assert.deepEqual([...m.keys()], ['peerfile:history', 'peerfile:resume:new', 'other']);
});
