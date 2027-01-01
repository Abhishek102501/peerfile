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
export const RELAY_TIMEOUT_MS = 8000; // no DataChannel by then -> tracker relay
const HEADER = 12; // index u32, offset u32, total u32

/** Base64 for relay chunks (chunked to avoid call-stack limits on btoa). */
export function bytesToBase64(buf) {
  const bytes = new Uint8Array(buf); let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
export function base64ToBytes(b64) {
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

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
  constructor(url, roomId, peerId, token) {
    this.token = token; // secret proving we own peerId (peer ids are public)
    this.key = url + '|' + roomId + '|' + peerId;
    this.url = url; this.roomId = roomId; this.peerId = peerId;
    this.handlers = new Map(); this.presence = 0; this.queue = [];
    this.pendingSignals = new Map(); this.reconnects = 0; this.closed = false;
    this.connectWs();
  }
  connectWs() {
    if (this.closed) return;
    clearTimeout(this.reconnectTimer); this.reconnectTimer = null;
    const ws = this.ws = new WebSocket(this.url);
    this.ws.onopen = () => { this.reconnects = 0; this.register();
      for (const m of this.queue.splice(0)) this.rawSend(m); };
    this.ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'connected') return;
      // Tracker no longer knows us (restart, or removed after a long outage).
      if (m.type === 'error' && /^(Room not found|Peer not in room)/.test(m.message || '')) this.onLost?.();
      if (m.type === 'peer-offline' || m.type === 'error') {
        const h = m.from && this.handlers.get(m.from);
        if (h) h.handleSignal(m); else for (const x of this.handlers.values()) x.handleSignal(m);
        return;
      }
      const h = m.from && this.handlers.get(m.from);
      if (h) h.handleSignal(m);
      else if (m.from) {
        const q = this.pendingSignals.get(m.from) || []; if (q.length < 50) q.push(m); this.pendingSignals.set(m.from, q);
        // A peer we have no link to yet wants one: owner creates it, attach() replays the queue.
        if (m.type === 'offer' || m.type === 'relay-want') this.onIncoming?.(m.from);
      }
    };
    this.ws.onclose = () => {
      if (this.closed || this.ws !== ws) return;
      // Never give up while a share/download is alive: laptop sleep, Wi-Fi
      // change or a tracker cold start easily outlast a fixed retry budget.
      const d = Math.min(8000, 500 * 2 ** Math.min(this.reconnects++, 4));
      clearTimeout(this.reconnectTimer); this.reconnectTimer = setTimeout(() => this.connectWs(), d);
      if (this.reconnects === 5) for (const h of this.handlers.values()) h.onNotice(new Error('Signaling connection lost — still reconnecting…'));
    };
    this.ws.onerror = () => {};
  }
  register() { this.rawSend({ type: 'register', token: this.token }); }
  /** Error replies trigger this; throttled or it would loop at network speed. */
  recover() {
    if (this.recoverTimer) return;
    this.recoverTimer = setTimeout(() => { this.recoverTimer = null; }, 2000);
    this.reregister();
  }
  reregister() { if (this.ws?.readyState === 1) this.register(); else if (!this.closed && this.ws?.readyState !== 0) this.connectWs(); }
  rawSend(m) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ roomId: this.roomId, from: this.peerId, ...m })); }
  send(to, m) { const msg = { to, ...m }; if (this.ws?.readyState === 1) this.rawSend(msg); else this.queue.push(msg); }
  get bufferedAmount() { return this.ws?.bufferedAmount || 0; }
  get wsOpen() { return this.ws?.readyState === 1; }
  attach(remoteId, link) {
    this.handlers.set(remoteId, link);
    const queued = this.pendingSignals.get(remoteId) || []; this.pendingSignals.delete(remoteId);
    // After the constructor returns, so callbacks can already use the link.
    queueMicrotask(() => { for (const m of queued) link.handleSignal(m); });
  }
  detach(remoteId, link) {
    if (this.handlers.get(remoteId) === link) this.handlers.delete(remoteId);
    this.maybeClose();
  }
  acquire() { this.presence++; }
  release() { this.presence = Math.max(0, this.presence - 1); this.maybeClose(); }
  maybeClose() {
    if (!this.handlers.size && !this.presence) { this.closed = true; clearTimeout(this.reconnectTimer); clearTimeout(this.recoverTimer); hubs.delete(this.key); try { this.ws?.close(); } catch {} }
  }
}
function hubFor(url, roomId, peerId, token) {
  const key = url + '|' + roomId + '|' + peerId;
  if (!hubs.has(key)) hubs.set(key, new SignalingHub(url, roomId, peerId, token));
  return hubs.get(key);
}
/** Register sender presence on signaling immediately at share time. */
export function registerPresence({ roomId, peerId, token, signalingUrl, onIncoming, onLost }) {
  const existed = hubs.has(signalingUrl + '|' + roomId + '|' + peerId);
  const hub = hubFor(signalingUrl, roomId, peerId, token); hub.acquire();
  hub.onIncoming = onIncoming; hub.onLost = onLost;
  if (existed) hub.reregister(); // room was recreated: tracker forgot us
  return Object.assign(() => hub.release(), { reregister: () => hub.reregister() });
}

export class PeerLink {
  constructor({ roomId, peerId, token, remoteId, signalingUrl, iceServers, onChunk, onOpen, onState, onError, onNotice, onRelayMode, onDirect, onDead, canRelay, offlineGraceMs = 15000, connectTimeoutMs = 30000, relayTimeoutMs = RELAY_TIMEOUT_MS }) {
    this.roomId = roomId; this.peerId = peerId; this.remoteId = remoteId;
    this.onChunk = onChunk; this.onOpen = onOpen; this.onState = onState || (() => {});
    this.onError = onError || (() => {}); this.onNotice = onNotice || this.onError;
    this.onRelayMode = onRelayMode || (() => {}); this.onDirect = onDirect || (() => {});
    this.onDead = onDead || (() => {}); this.canRelay = canRelay || (() => true); // relay is for the last resort
    this.offlineGraceMs = offlineGraceMs; this.offlineSince = 0; this.lastRx = 0; this.signalingUrl = signalingUrl;
    this.closed = false;
    this.initiator = false; this.offerRetries = 0; this.offlineNotified = false;
    this.iceServers = iceServers || iceServersFromEnv(import.meta.env || {});
    this.timeoutMs = Math.min(relayTimeoutMs, connectTimeoutMs);
    this.hub = hubFor(signalingUrl, roomId, peerId, token);
    this.createPc();
    this.hub.attach(remoteId, this);
  }
  /** Fresh connection state. Also used when the remote starts over (cancel +
   * rejoin): answering its new offer from the old pc can never connect. */
  createPc() {
    const oldPc = this.pc, oldCh = this.channel;
    this.pc = null; this.channel = null;
    try { oldCh?.close(); } catch {} try { oldPc?.close(); } catch {}
    this.iceQueue = []; this.localIce = []; this.remoteSet = false; this.lastAnswer = null; this.remoteOffer = null;
    this.partial = new Map(); this.opened = false; this.relay = false;
    const pc = this.pc = new RTCPeerConnection({ iceServers: this.iceServers });
    pc.onicecandidate = e => { if (!e.candidate || this.pc !== pc) return;
      // Offer must reach the remote before its candidates, or a remote that is
      // about to reset would apply them to its old connection.
      if (this.initiator && !this.lastOffer) this.localIce.push(e.candidate);
      else this.send({ type: 'ice', payload: e.candidate }); };
    pc.ondatachannel = e => { if (this.pc === pc) this.bind(e.channel); };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      const s = pc.connectionState; this.onState(s);
      // Direct path dead (strict NAT, STUN-only): fall back to tracker relay
      // instead of failing the transfer. P2P remains primary when it works.
      if ((s === 'failed' || s === 'closed') && !this.closed) {
        // The channel can keep claiming 'open' on a failed connection, which
        // would block the fallback and hang the transfer.
        const ch = this.channel; this.channel = null; try { ch?.close(); } catch {}
        this.enableRelay('peer connection ' + s);
      }
    };
    pc.oniceconnectionstatechange = () => { if (this.pc === pc) this.onState('ice:' + pc.iceConnectionState); };
    // Reproduced live: signaling OK, DataChannel never opens (cloud NAT).
    // Don't hang to the old 30s timeout — switch to relay after ~8s.
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (!this.opened && !this.closed) this.enableRelay('no direct connection in ' + Math.round(this.timeoutMs / 1000) + 's'); }, this.timeoutMs);
  }
  async handleSignal(m) {
    if (this.closed) return;
    let pc = this.pc;
    if (m.type !== 'peer-offline' && m.type !== 'error') this.offlineSince = 0;
    try {
      if (m.type === 'offer') {
        const id = m.payload?.sdp;
        if (this.remoteOffer !== null && this.remoteOffer === id) { // resent offer
          if (this.lastAnswer) this.send({ type: 'answer', payload: this.lastAnswer });
          return;
        }
        if (this.initiator) {
          // Both sides offered at once: exactly one (lower id) keeps its offer.
          if (!this.remoteSet && this.peerId < this.remoteId) return;
          this.initiator = false; this.lastOffer = null; this.createPc();
        } else if (this.remoteOffer !== null) this.createPc(); // remote restarted
        pc = this.pc; this.remoteOffer = id;
        await pc.setRemoteDescription(m.payload); if (this.pc !== pc) return;
        this.remoteSet = true; await this.flushIce();
        const a = await pc.createAnswer(); await pc.setLocalDescription(a); if (this.pc !== pc) return;
        this.lastAnswer = a;
        this.send({ type: 'answer', payload: a });
      } else if (m.type === 'answer') {
        if (!this.remoteSet) { await this.pc.setRemoteDescription(m.payload); this.remoteSet = true; await this.flushIce(); }
      } else if (m.type === 'ice' && m.payload) {
        if (this.remoteSet) await this.pc.addIceCandidate(m.payload).catch(() => {});
        else this.iceQueue.push(m.payload);
      } else if (m.type === 'relay-want' && Number.isInteger(m.index)) {
        this.enableRelay('other peer has no direct connection', true);
        this.onChunk?.({ type: 'want', index: m.index, via: 'relay' });
      } else if (m.type === 'relay-chunk' && Number.isInteger(m.index) && typeof m.data === 'string') {
        this.lastRx = Date.now();
        this.onChunk?.({ type: 'chunk-data', index: m.index, data: base64ToBytes(m.data), via: 'relay' });
      } else if (m.type === 'peer-offline') {
        if (this.relay) { // gone longer than a reconnect takes: fatal
          this.offlineSince ||= Date.now();
          if (!this.offlineFatal && Date.now() - this.offlineSince >= this.offlineGraceMs) { this.offlineFatal = true;
            this.onError(new Error('Other peer offline — sender tab closed? Ask them to re-share, then retry.')); }
          return;
        }
        if (!this.offlineNotified) { this.offlineNotified = true;
          this.onNotice(new Error('Other peer not on signaling yet — retrying automatically…')); }
        if (this.initiator && !this.opened && !this.closed && this.offerRetries < 10 && !this.retryTimer) {
          this.retryTimer = setTimeout(() => { this.retryTimer = null; this.offerRetries++;
            if (!this.opened && !this.closed && this.lastOffer) this.send({ type: 'offer', payload: this.lastOffer }); }, 2000);
        }
      } else if (m.type === 'error' && m.from && /^Recipient not in room/.test(m.message || '')) {
        if (this.relay) this.onError(new Error('The other peer left the room. Ask the sender to open their tab, then retry.'));
      } else if (m.type === 'error') {
        // Tracker restart/deploy wipes in-memory rooms and registrations:
        // 'Room not found' / 'Invalid signaling message' (old backend during
        // rollout) must NOT kill the transfer. Re-register, notify, and let
        // the caller's watchdog re-join + re-request chunks.
        this.hub.recover();
        if (!this.errorNotified) { this.errorNotified = true;
          this.onNotice(new Error((m.message || 'Signaling error') + ' — recovering automatically…')); }
        clearTimeout(this.errorTimer);
        this.errorTimer = setTimeout(() => { this.errorNotified = false; }, 10000);
      }
      if (m.type === 'offer' || m.type === 'answer') this.offlineNotified = false;
    } catch (err) { if (this.pc === pc && !this.closed) this.onError(err); }
  }
  async flushIce() { for (const c of this.iceQueue.splice(0)) await this.pc.addIceCandidate(c).catch(() => {}); }
  send(m) { this.hub.send(this.remoteId, m); }
  bind(ch) {
    this.channel = ch; ch.binaryType = 'arraybuffer'; ch.bufferedAmountLowThreshold = 1024 * 1024;
    ch.onopen = () => { if (this.channel !== ch) return; const wasRelay = this.relay; this.relay = false; this.opened = true; clearTimeout(this.timer); this.onState('open'); this.onDirect(); if (!wasRelay) this.onOpen?.(); };
    ch.onclose = () => { if (this.channel !== ch) return; this.onState('channel-closed'); if (!this.closed) this.enableRelay('data channel closed'); };
    ch.onerror = () => { if (this.channel === ch && !this.closed && !this.opened) this.enableRelay('data channel error'); };
    ch.onmessage = e => {
      if (this.channel !== ch) return;
      this.lastRx = Date.now();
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
    this.initiator = true;
    const ch = this.pc.createDataChannel('peerfile', { ordered: true }); this.bind(ch);
    const offer = await this.pc.createOffer(); await this.pc.setLocalDescription(offer);
    this.lastOffer = offer;
    this.send({ type: 'offer', payload: offer });
    for (const c of this.localIce.splice(0)) this.send({ type: 'ice', payload: c });
  }
  isOpen() { return this.relay ? this.hub.wsOpen : this.channel?.readyState === 'open'; }
  /** Switch transport to tracker WebSocket relay. Idempotent; fires onOpen so
   * the caller's pump (rarest-first, same SHA verify) runs unchanged. */
  enableRelay(reason, asked = false) {
    if (this.closed || this.relay || this.channel?.readyState === 'open') return;
    if (!asked && !this.canRelay()) { clearTimeout(this.timer); this.onDead(reason); return; }
    this.relay = true; this.opened = true; clearTimeout(this.timer);
    this.onState('relay'); this.onRelayMode(reason); this.onOpen?.();
  }
  request(index) {
    if (this.channel?.readyState === 'open') this.channel.send(JSON.stringify({ type: 'want', index }));
    else if (this.relay) this.send({ type: 'relay-want', index });
  }
  async sendChunk(file, manifest, index) {
    const c = manifest.chunks[index]; if (!c) return;
    return this.sendBytes(index, new Uint8Array(await file.slice(index * manifest.chunkSize, index * manifest.chunkSize + c.size).arrayBuffer()));
  }
  /** Small control message, direct connection only. */
  tell(m) { try { if (this.channel?.readyState === 'open') this.channel.send(JSON.stringify(m)); } catch {} }
  async sendBytes(index, buf) {
    const ch = this.channel; // pin: a reset mid-chunk must not mix connections
    if (ch?.readyState !== 'open') {
      if (!this.relay) return;
      while (this.hub.bufferedAmount > 4 * 1024 * 1024) { // relay backpressure
        if (this.closed || !this.hub.wsOpen) return;
        await new Promise(r => setTimeout(r, 100));
      }
      this.send({ type: 'relay-chunk', index, data: bytesToBase64(buf) });
      return;
    }
    for (let off = 0; off < buf.byteLength; off += FRAME_SIZE) {
      while (ch.bufferedAmount > 4 * 1024 * 1024) {
        if (ch.readyState !== 'open') return;
        await new Promise(r => { const t = setTimeout(r, 250); ch.addEventListener('bufferedamountlow', () => { clearTimeout(t); r(); }, { once: true }); });
      }
      const piece = buf.subarray(off, Math.min(buf.byteLength, off + FRAME_SIZE));
      const framed = new Uint8Array(HEADER + piece.byteLength); const v = new DataView(framed.buffer);
      v.setUint32(0, index); v.setUint32(4, off); v.setUint32(8, buf.byteLength); framed.set(piece, HEADER);
      if (ch.readyState !== 'open') return;
      ch.send(framed.buffer);
    }
  }
  close() { this.closed = true; clearTimeout(this.timer); clearTimeout(this.retryTimer);
    try { this.channel?.close(); } catch {} try { this.pc.close(); } catch {} this.hub.detach(this.remoteId, this); }
}
