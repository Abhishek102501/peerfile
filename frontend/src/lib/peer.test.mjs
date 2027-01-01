import test from 'node:test'; import assert from 'node:assert';

// Fakes for browser globals used by peer.mjs
class FakeWS {
  static instances = [];
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; FakeWS.instances.push(this);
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
  onChunk() {}, onOpen() {}, onState() {}, onError: extra.onError || (() => {}),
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
