/** WebRTC DataChannel peer connection with signaling over tracker WebSocket.
 * ICE queued until remote description, 16 KiB sub-framing (Firefox/Safari
 * message limits), bounded reconnect, connect timeout, cleanup.
 *
 * Signaling is multiplexed: ONE WebSocket per (room, peer) shared by all
 * PeerLinks, routed by `from`. Previously every PeerLink opened its own
 * socket and re-registered the same room:peerId key, so links overwrote each
 * other on the tracker; and the receiver's offer raced the sender's first
 * poll, was dropped as peer-offline, and never resent -> stuck at 0%.
 * Sender now registers presence at share time, backend queues early offers,
 * and the initiator resends its offer (bounded) on peer-offline. */
export const FRAME_SIZE = 16 * 1024;
const HEADER = 12; // index u32, offset u32, total u32

export function iceServersFromEnv(env = {}) {
  const servers = [{ urls: env.VITE_STUN_URL || 'stun:stun.l.google.com:19302' }];
  if (env.VITE_TURN_URL) servers.push({
    urls: env.VITE_TURN_URL.split(',').map(s => s.trim()).filter(Boolean),
    username: env.VITE_TURN_USERNAME || undefined,
    credential: env.VITE_TURN_CREDENTIAL || undefined,
  });
  return servers;
}

const hubs = new Map();
class SignalingHub {
  constructor(url, roomId, peerId) {
    this.key = url + '|' + roomId + '|' + peerId;
    this.url = url; this.roomId = roomId; this.peerId = peerId;
    this.handlers = new Map(); this.presence = 0; this.queue = [];
    this.pendingSignals = new Map(); this.reconnects = 0; this.closed = false;
    this.connectWs();
  }
  connectWs() {
    if (this.closed) return;
    this.ws = new WebSocket(this.url);
    this.ws.onopen = () => { this.reconnects = 0; this.rawSend({ type: 'register' });
      for (const m of this.queue.splice(0)) this.rawSend(m); };
    this.ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'connected') return;
      if (m.type === 'peer-offline' || m.type === 'error') {
        const h = m.from && this.handlers.get(m.from);
        if (h) h.handleSignal(m); else for (const x of this.handlers.values()) x.handleSignal(m);
        return;
      }
      const h = m.from && this.handlers.get(m.from);
      if (h) h.handleSignal(m);
      else if (m.from) { const q = this.pendingSignals.get(m.from) || []; q.push(m); this.pendingSignals.set(m.from, q); }
    };
    this.ws.onclose = () => {
      if (this.closed) return;
      if (this.reconnects < 5) { const d = Math.min(8000, 500 * 2 ** this.reconnects++); setTimeout(() => this.connectWs(), d); }
      else for (const h of this.handlers.values()) h.onError(new Error('Signaling WebSocket closed. Check backend URL / network.'));
    };
    this.ws.onerror = () => {};
  }
  rawSend(m) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ roomId: this.roomId, from: this.peerId, ...m })); }
  send(to, m) { const msg = { to, ...m }; if (this.ws?.readyState === 1) this.rawSend(msg); else this.queue.push(msg); }
  attach(remoteId, link) {
    this.handlers.set(remoteId, link);
    for (const m of this.pendingSignals.get(remoteId) || []) link.handleSignal(m);
    this.pendingSignals.delete(remoteId);
  }
  detach(remoteId, link) {
    if (this.handlers.get(remoteId) === link) this.handlers.delete(remoteId);
    this.maybeClose();
  }
  acquire() { this.presence++; }
  release() { this.presence = Math.max(0, this.presence - 1); this.maybeClose(); }
  maybeClose() {
    if (!this.handlers.size && !this.presence) { this.closed = true; hubs.delete(this.key); try { this.ws?.close(); } catch {} }
  }
}
function hubFor(url, roomId, peerId) {
  const key = url + '|' + roomId + '|' + peerId;
  if (!hubs.has(key)) hubs.set(key, new SignalingHub(url, roomId, peerId));
  return hubs.get(key);
}
/** Register sender presence on signaling immediately at share time. */
export function registerPresence({ roomId, peerId, signalingUrl }) {
  const hub = hubFor(signalingUrl, roomId, peerId); hub.acquire();
  return () => hub.release();
}

export class PeerLink {
  constructor({ roomId, peerId, remoteId, signalingUrl, iceServers, onChunk, onOpen, onState, onError, connectTimeoutMs = 30000 }) {
    this.roomId = roomId; this.peerId = peerId; this.remoteId = remoteId;
    this.onChunk = onChunk; this.onOpen = onOpen; this.onState = onState || (() => {});
    this.onError = onError || (() => {}); this.signalingUrl = signalingUrl;
    this.closed = false; this.iceQueue = []; this.remoteSet = false;
    this.partial = new Map(); this.opened = false;
    this.initiator = false; this.offerRetries = 0; this.offlineNotified = false;
    this.pc = new RTCPeerConnection({ iceServers: iceServers || iceServersFromEnv(import.meta.env || {}) });
    this.pc.onicecandidate = e => { if (e.candidate) this.send({ type: 'ice', payload: e.candidate }); };
    this.pc.ondatachannel = e => this.bind(e.channel);
    this.pc.onconnectionstatechange = () => {
      const s = this.pc.connectionState; this.onState(s);
      if ((s === 'failed' || s === 'closed') && !this.closed) this.onError(new Error('Peer connection ' + s + ' — check network/NAT or configure TURN.'));
    };
    this.pc.oniceconnectionstatechange = () => this.onState('ice:' + this.pc.iceConnectionState);
    this.hub = hubFor(signalingUrl, roomId, peerId);
    this.hub.attach(remoteId, this);
    this.timer = setTimeout(() => { if (!this.opened && !this.closed) this.onError(new Error('Connection timed out. Other peer may have left, or strict NAT needs TURN.')); }, connectTimeoutMs);
  }
  async handleSignal(m) {
    try {
      if (m.type === 'offer') {
        if (this.remoteSet && this.lastAnswer) { this.send({ type: 'answer', payload: this.lastAnswer }); return; }
        await this.pc.setRemoteDescription(m.payload); this.remoteSet = true; await this.flushIce();
        const a = await this.pc.createAnswer(); await this.pc.setLocalDescription(a); this.lastAnswer = a;
        this.send({ type: 'answer', payload: a });
      } else if (m.type === 'answer') {
        if (!this.remoteSet) { await this.pc.setRemoteDescription(m.payload); this.remoteSet = true; await this.flushIce(); }
      } else if (m.type === 'ice' && m.payload) {
        if (this.remoteSet) await this.pc.addIceCandidate(m.payload).catch(() => {});
        else this.iceQueue.push(m.payload);
      } else if (m.type === 'peer-offline') {
        if (!this.offlineNotified) { this.offlineNotified = true;
          this.onError(new Error('Other peer not on signaling yet — retrying automatically…')); }
        if (this.initiator && !this.opened && !this.closed && this.offerRetries < 10 && !this.retryTimer) {
          this.retryTimer = setTimeout(() => { this.retryTimer = null; this.offerRetries++;
            if (!this.opened && !this.closed && this.lastOffer) this.send({ type: 'offer', payload: this.lastOffer }); }, 2000);
        }
      } else if (m.type === 'error') this.onError(new Error(m.message || 'Signaling error'));
      if (m.type === 'offer' || m.type === 'answer') this.offlineNotified = false;
    } catch (err) { this.onError(err); }
  }
  async flushIce() { for (const c of this.iceQueue.splice(0)) await this.pc.addIceCandidate(c).catch(() => {}); }
  send(m) { this.hub.send(this.remoteId, m); }
  bind(ch) {
    this.channel = ch; ch.binaryType = 'arraybuffer'; ch.bufferedAmountLowThreshold = 1024 * 1024;
    ch.onopen = () => { this.opened = true; clearTimeout(this.timer); this.onState('open'); this.onOpen?.(); };
    ch.onclose = () => { this.onState('channel-closed'); if (!this.closed) this.onError(new Error('DataChannel closed (peer may have disconnected).')); };
    ch.onerror = () => { if (!this.closed) this.onError(new Error('DataChannel error')); };
    ch.onmessage = e => {
      if (typeof e.data === 'string') { try { this.onChunk?.(JSON.parse(e.data)); } catch {} return; }
      if (e.data.byteLength < HEADER) return;
      const v = new DataView(e.data); const index = v.getUint32(0), offset = v.getUint32(4), total = v.getUint32(8);
      let p = this.partial.get(index);
      if (!p) { p = { buf: new Uint8Array(total), got: 0, total }; this.partial.set(index, p); }
      const piece = new Uint8Array(e.data, HEADER); p.buf.set(piece, offset); p.got += piece.byteLength;
      if (p.got >= p.total) { this.partial.delete(index); this.onChunk?.({ type: 'chunk-data', index, data: p.buf.buffer }); }
    };
  }
  async connect() {
    const ch = this.pc.createDataChannel('peerfile', { ordered: true }); this.bind(ch);
    const offer = await this.pc.createOffer(); await this.pc.setLocalDescription(offer);
    this.initiator = true; this.lastOffer = offer;
    this.send({ type: 'offer', payload: offer });
  }
  request(index) { if (this.channel?.readyState === 'open') this.channel.send(JSON.stringify({ type: 'want', index })); }
  async sendChunk(file, manifest, index) {
    const c = manifest.chunks[index]; if (!c || this.channel?.readyState !== 'open') return;
    const buf = new Uint8Array(await file.slice(index * manifest.chunkSize, index * manifest.chunkSize + c.size).arrayBuffer());
    for (let off = 0; off < buf.byteLength; off += FRAME_SIZE) {
      while (this.channel.bufferedAmount > 4 * 1024 * 1024) {
        if (this.channel.readyState !== 'open') return;
        await new Promise(r => { const t = setTimeout(r, 250); this.channel.addEventListener('bufferedamountlow', () => { clearTimeout(t); r(); }, { once: true }); });
      }
      const piece = buf.subarray(off, Math.min(buf.byteLength, off + FRAME_SIZE));
      const framed = new Uint8Array(HEADER + piece.byteLength); const v = new DataView(framed.buffer);
      v.setUint32(0, index); v.setUint32(4, off); v.setUint32(8, buf.byteLength); framed.set(piece, HEADER);
      this.channel.send(framed.buffer);
    }
  }
  close() { this.closed = true; clearTimeout(this.timer); clearTimeout(this.retryTimer);
    try { this.channel?.close(); } catch {} try { this.pc.close(); } catch {} this.hub.detach(this.remoteId, this); }
}
