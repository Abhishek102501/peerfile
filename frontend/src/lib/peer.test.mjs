import test from 'node:test'; import assert from 'node:assert';

// Fakes for browser globals used by peer.mjs
class FakeWS {
  static instances = [];
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; this.bufferedAmount = 0; FakeWS.instances.push(this);
    queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
  send(s) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; this.onclose?.(); }
  deliver(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
}
class FakePC {
  constructor() { this.connectionState = 'new'; this.signalingState = 'stable'; }
  createDataChannel() { return { readyState: 'connecting', send() {}, close() {}, addEventListener() {} }; }
  async createOffer() { return { type: 'offer', sdp: 'o' }; }
  async createAnswer() { return { type: 'answer', sdp: 'a' }; }
  async setLocalDescription() {}
  async setRemoteDescription() { this.remoteSet = true; }
  async addIceCandidate() {}
  close() {}
}
globalThis.WebSocket = FakeWS; globalThis.RTCPeerConnection = FakePC;
const { PeerLink, registerPresence } = await import('./peer.mjs');
const tick = () => new Promise(r => setTimeout(r, 10));
const mk = (roomId, remoteId, extra = {}) => new PeerLink({
  roomId, peerId: 'me', remoteId, signalingUrl: 'ws://t/ws', iceServers: [],
  onChunk: extra.onChunk || (() => {}), onOpen: extra.onOpen || (() => {}),
  onState() {}, onError: extra.onError || (() => {}), onNotice: extra.onNotice,
  onRelayMode: extra.onRelayMode, offlineGraceMs: extra.offlineGraceMs, canRelay: extra.canRelay, onDead: extra.onDead, relayTimeoutMs: extra.relayTimeoutMs,
  connectTimeoutMs: extra.connectTimeoutMs ?? 60000 });

test('presence registers sender on signaling immediately at share time', async () => {
  FakeWS.instances = [];
  const release = registerPresence({ roomId: 'ROOM1', peerId: 'me', signalingUrl: 'ws://t/ws' });
  await tick();
  assert.equal(FakeWS.instances.length, 1);
  assert.deepEqual(FakeWS.instances[0].sent[0], { roomId: 'ROOM1', from: 'me', type: 'register' });
  release();
});

test('links to different remotes share one socket, routed by from', async () => {
  FakeWS.instances = [];
  const a = mk('ROOM2', 'alice'), b = mk('ROOM2', 'bob');
  await tick();
  assert.equal(FakeWS.instances.length, 1, 'one multiplexed WS, no registration overwrite');
  const ws = FakeWS.instances[0];
  assert.equal(ws.sent.filter(m => m.type === 'register').length, 1);
  ws.deliver({ type: 'offer', from: 'bob', to: 'me', payload: { type: 'offer', sdp: 'x' } });
  await tick();
  const answers = ws.sent.filter(m => m.type === 'answer');
  assert.equal(answers.length, 1); assert.equal(answers[0].to, 'bob');
  a.close(); b.close();
});

test('peer-offline resends offer (bounded) and notifies UI once', async () => {
  FakeWS.instances = [];
  let errors = 0;
  const link = mk('ROOM3', 'seed', { onError: () => errors++ });
  await link.connect(); await tick();
  const ws = FakeWS.instances[0];
  assert.equal(ws.sent.filter(m => m.type === 'offer').length, 1);
  ws.deliver({ type: 'peer-offline', from: 'seed', to: 'me' });
  ws.deliver({ type: 'peer-offline', from: 'seed', to: 'me' });
  ws.deliver({ type: 'peer-offline', from: 'seed', to: 'me' });
  assert.equal(errors, 1, 'no repeated peer-offline spam');
  await new Promise(r => setTimeout(r, 2200));
  assert.equal(ws.sent.filter(m => m.type === 'offer').length, 2, 'offer resent after peer-offline');
  link.close();
});

test('duplicate offer resends answer instead of crashing', async () => {
  FakeWS.instances = [];
  const link = mk('ROOM4', 'leecher'); await tick();
  const ws = FakeWS.instances[0];
  const offer = { type: 'offer', from: 'leecher', to: 'me', payload: { type: 'offer', sdp: 'x' } };
  ws.deliver(offer); await tick(); ws.deliver(offer); await tick();
  assert.equal(ws.sent.filter(m => m.type === 'answer').length, 2);
  link.close();
});

test('no DataChannel in time -> relay mode, want/chunk over tracker WS', async () => {
  FakeWS.instances = [];
  const got = []; let relayReason = null, opened = 0;
  const link = mk('ROOM5', 'seed', { relayTimeoutMs: 30,
    onChunk: m => got.push(m), onOpen: () => opened++,
    onRelayMode: r => { relayReason = r; } });
  await link.connect(); await tick();
  assert.equal(link.relay, false, 'P2P primary during grace period');
  await new Promise(r => setTimeout(r, 60));
  assert.equal(link.relay, true); assert.ok(relayReason); assert.equal(opened, 1);
  assert.equal(link.isOpen(), true);
  const ws = FakeWS.instances[0];
  link.request(2);
  assert.deepEqual(ws.sent.at(-1), { roomId: 'ROOM5', from: 'me', to: 'seed', type: 'relay-want', index: 2 });
  const payload = new Uint8Array([1, 2, 3, 250]);
  ws.deliver({ type: 'relay-chunk', from: 'seed', to: 'me', index: 2, data: Buffer.from(payload).toString('base64') });
  assert.equal(got.length, 1); assert.equal(got[0].type, 'chunk-data'); assert.equal(got[0].via, 'relay');
  assert.deepEqual([...new Uint8Array(got[0].data)], [1, 2, 3, 250]);
  link.close();
});

test('sender serves relay-want with base64 relay-chunk', async () => {
  FakeWS.instances = [];
  const wants = [];
  const link = mk('ROOM6', 'leecher', { relayTimeoutMs: 30, onChunk: m => wants.push(m) });
  await tick(); await new Promise(r => setTimeout(r, 60));
  assert.equal(link.relay, true);
  const ws = FakeWS.instances[0];
  ws.deliver({ type: 'relay-want', from: 'leecher', to: 'me', index: 0 });
  assert.deepEqual(wants, [{ type: 'want', index: 0, via: 'relay' }]);
  const file = { slice: () => ({ arrayBuffer: async () => new Uint8Array([9, 8, 7]).buffer }) };
  await link.sendChunk(file, { chunkSize: 262144, chunks: [{ index: 0, size: 3 }] }, 0);
  const sent = ws.sent.at(-1);
  assert.equal(sent.type, 'relay-chunk'); assert.equal(sent.to, 'leecher');
  assert.deepEqual([...Buffer.from(sent.data, 'base64')], [9, 8, 7]);
  link.close();
});

test('DataChannel opening in time prevents relay', async () => {
  FakeWS.instances = [];
  let relayed = false;
  const link = mk('ROOM7', 'seed', { relayTimeoutMs: 40, onRelayMode: () => { relayed = true; } });
  await link.connect(); await tick();
  link.channel.readyState = 'open'; link.channel.onopen();
  await new Promise(r => setTimeout(r, 80));
  assert.equal(link.relay, false); assert.equal(relayed, false); assert.equal(link.isOpen(), true);
  link.close();
});

test('peer-offline in relay mode is fatal (caller clears running flag)', async () => {
  FakeWS.instances = [];
  const errors = [];
  const link = mk('ROOM8', 'seed', { relayTimeoutMs: 30, offlineGraceMs: 0, onError: e => errors.push(e.message) });
  await link.connect(); await tick();
  await new Promise(r => setTimeout(r, 60));
  assert.equal(link.relay, true);
  FakeWS.instances[0].deliver({ type: 'peer-offline', from: 'seed', to: 'me' });
  assert.equal(errors.length, 1); assert.match(errors[0], /offline/);
  link.close();
});

test('signaling error (room lost on tracker restart) is non-fatal and re-registers', async () => {
  FakeWS.instances = [];
  const errors = [], notices = [];
  const link = mk('ROOM9', 'seed', { relayTimeoutMs: 30, onError: e => errors.push(e.message), onNotice: e => notices.push(e.message) });
  await link.connect(); await tick();
  await new Promise(r => setTimeout(r, 60));
  assert.equal(link.relay, true);
  const ws = FakeWS.instances[0];
  ws.deliver({ type: 'error', message: 'Room not found or expired' });
  ws.deliver({ type: 'error', message: 'Invalid signaling message' });
  assert.equal(errors.length, 0); // not fatal: watchdog re-join + re-request recovers
  assert.equal(notices.length, 1); assert.match(notices[0], /recovering/);
  assert.ok(ws.sent.some(m => m.type === 'register')); // re-registered
  link.close();
});

test('a NEW offer (receiver cancelled and rejoined) gets a fresh connection', async () => {
  FakeWS.instances = [];
  const link = mk('ROOM10', 'leecher'); await tick();
  const ws = FakeWS.instances[0]; const offer = sdp => ({ type: 'offer', from: 'leecher', to: 'me', payload: { type: 'offer', sdp } });
  ws.deliver(offer('first')); await tick(); const pc1 = link.pc;
  link.enableRelay('old connection closed');
  ws.deliver(offer('second')); await tick();
  assert.notEqual(link.pc, pc1, 'old RTCPeerConnection must not answer a new offer');
  assert.equal(link.relay, false, 'P2P is retried');
  assert.equal(ws.sent.filter(m => m.type === 'answer').length, 2);
  link.close();
});

test('signaling reconnects past the old 5-try budget and re-registers with token', async t => {
  FakeWS.instances = [];
  const release = registerPresence({ roomId: 'ROOM11', peerId: 'me', token: 'secret', signalingUrl: 'ws://t/ws' });
  await Promise.resolve();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (let i = 0; i < 9; i++) { FakeWS.instances.at(-1).close(); t.mock.timers.tick(8000); }
  assert.equal(FakeWS.instances.length, 10);
  await Promise.resolve();
  assert.equal(FakeWS.instances.at(-1).sent[0].token, 'secret');
  release();
});

test('offer from an unknown peer asks the owner for a link and is replayed', async () => {
  FakeWS.instances = []; let link; const seen = [];
  const release = registerPresence({ roomId: 'ROOM12', peerId: 'me', signalingUrl: 'ws://t/ws', onIncoming: id => { seen.push(id); link = mk('ROOM12', id); } });
  await tick(); const ws = FakeWS.instances[0];
  ws.deliver({ type: 'offer', from: 'new', to: 'me', payload: { type: 'offer', sdp: 'x' } }); await tick();
  assert.deepEqual(seen, ['new']); assert.equal(ws.sent.filter(m => m.type === 'answer' && m.to === 'new').length, 1);
  link.close(); release();
});

test('simultaneous offers: exactly one side yields', async () => {
  for (const [remote, yields] of [['zed', false], ['abe', true]]) { // we are 'me'
    FakeWS.instances = [];
    const link = mk('ROOM13' + remote, remote); await link.connect(); await tick();
    const ws = FakeWS.instances[0]; ws.deliver({ type: 'offer', from: remote, to: 'me', payload: { type: 'offer', sdp: 'theirs' } }); await tick();
    assert.equal(ws.sent.some(m => m.type === 'answer'), yields, remote); link.close();
  }
});

test('link that may not relay is reported dead instead', async () => {
  let dead = 0; const link = mk('ROOM14', 'x', { relayTimeoutMs: 20, canRelay: () => false, onDead: () => dead++ });
  await new Promise(r => setTimeout(r, 50)); assert.equal(dead, 1); assert.equal(link.relay, false); link.close();
});

test('error replies do not cause a register storm', async () => {
  FakeWS.instances = []; let lost = 0;
  const release = registerPresence({ roomId: 'ROOM15', peerId: 'me', signalingUrl: 'ws://t/ws', onLost: () => lost++ });
  const link = mk('ROOM15', 'x'); await tick(); const ws = FakeWS.instances[0];
  for (let i = 0; i < 20; i++) ws.deliver({ type: 'error', message: 'Peer not in room' });
  assert.equal(ws.sent.filter(m => m.type === 'register').length, 2); assert.equal(lost, 20);
  link.close(); release();
});

test('relay to a peer that left the room fails that link only', async () => {
  FakeWS.instances = []; const errs = { gone: 0, other: 0 };
  const a = mk('ROOM16', 'gone', { relayTimeoutMs: 20, onError: () => errs.gone++ }), b = mk('ROOM16', 'other', { relayTimeoutMs: 20, onError: () => errs.other++ });
  await new Promise(r => setTimeout(r, 50));
  FakeWS.instances[0].deliver({ type: 'error', message: 'Recipient not in room', from: 'gone' });
  assert.deepEqual(errs, { gone: 1, other: 0 }); a.close(); b.close();
});

test('failed connection falls back even if its channel still claims to be open', async () => {
  FakeWS.instances = []; let relayed = 0;
  const link = mk('ROOM17', 'seed', { onRelayMode: () => relayed++ }); await link.connect(); await tick();
  link.channel.readyState = 'open'; link.channel.onopen(); assert.equal(link.isOpen(), true);
  link.pc.connectionState = 'failed'; link.pc.onconnectionstatechange();
  assert.equal(relayed, 1); assert.equal(link.relay, true); link.close();
});
