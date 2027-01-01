/** WebRTC DataChannel peer connection with signaling over tracker WebSocket.
 * Fixes vs prototype: ICE candidates queued until remote description is set,
 * signaling queued until socket opens, bounded WS reconnect, connect timeout,
 * state callbacks, cleanup, and 16 KiB sub-framing so a 256 KiB chunk never
 * exceeds browser DataChannel message limits (Firefox/Safari). */
export const FRAME_SIZE = 16 * 1024;
const HEADER = 12; // index u32, offset u32, total u32

export function iceServersFromEnv(env = {}) {
  const servers = [{ urls: env.VITE_STUN_URL || 'stun:stun.l.google.com:19302' }];
  // TURN opt-in via deployment env; use short-lived credentials from provider,
  // never commit permanent TURN credentials to source.
  if (env.VITE_TURN_URL) servers.push({
    urls: env.VITE_TURN_URL.split(',').map(s => s.trim()).filter(Boolean),
    username: env.VITE_TURN_USERNAME || undefined,
    credential: env.VITE_TURN_CREDENTIAL || undefined,
  });
  return servers;
}

export class PeerLink {
  constructor({ roomId, peerId, remoteId, signalingUrl, iceServers, onChunk, onOpen, onState, onError, connectTimeoutMs = 30000 }) {
    this.roomId = roomId; this.peerId = peerId; this.remoteId = remoteId;
    this.onChunk = onChunk; this.onOpen = onOpen; this.onState = onState || (() => {});
    this.onError = onError || (() => {}); this.signalingUrl = signalingUrl;
    this.closed = false; this.wsQueue = []; this.iceQueue = []; this.remoteSet = false;
    this.reconnects = 0; this.partial = new Map(); this.opened = false;
    this.pc = new RTCPeerConnection({ iceServers: iceServers || iceServersFromEnv(import.meta.env || {}) });
    this.pc.onicecandidate = e => { if (e.candidate) this.send({ type: 'ice', payload: e.candidate }); };
    this.pc.ondatachannel = e => this.bind(e.channel);
    this.pc.onconnectionstatechange = () => {
      const s = this.pc.connectionState; this.onState(s);
      if ((s === 'failed' || s === 'closed') && !this.closed) this.onError(new Error('Peer connection ' + s + ' — check network/NAT or configure TURN.'));
    };
    this.pc.oniceconnectionstatechange = () => this.onState('ice:' + this.pc.iceConnectionState);
    this.connectWs();
    this.timer = setTimeout(() => { if (!this.opened && !this.closed) this.onError(new Error('Connection timed out. Other peer may have left, or strict NAT needs TURN.')); }, connectTimeoutMs);
  }
  connectWs() {
    if (this.closed) return;
    this.ws = new WebSocket(this.signalingUrl);
    this.ws.onopen = () => { this.reconnects = 0; this.rawSend({ type: 'register' }); for (const m of this.wsQueue.splice(0)) this.rawSend(m); };
    this.ws.onmessage = async e => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      try {
        if (m.type === 'offer') {
          await this.pc.setRemoteDescription(m.payload); this.remoteSet = true; await this.flushIce();
          const a = await this.pc.createAnswer(); await this.pc.setLocalDescription(a);
          this.send({ type: 'answer', payload: a });
        } else if (m.type === 'answer') { await this.pc.setRemoteDescription(m.payload); this.remoteSet = true; await this.flushIce(); }
        else if (m.type === 'ice' && m.payload) {
          if (this.remoteSet) await this.pc.addIceCandidate(m.payload).catch(() => {});
          else this.iceQueue.push(m.payload);
        } else if (m.type === 'peer-offline') this.onError(new Error('Other peer not on signaling yet — retry in a few seconds.'));
        else if (m.type === 'error') this.onError(new Error(m.message || 'Signaling error'));
      } catch (err) { this.onError(err); }
    };
    this.ws.onclose = () => {
      if (this.closed || this.opened) return;
      if (this.reconnects < 5) { const d = Math.min(8000, 500 * 2 ** this.reconnects++); this.onState('signaling-reconnect'); setTimeout(() => this.connectWs(), d); }
      else this.onError(new Error('Signaling WebSocket closed. Check backend URL / network.'));
    };
    this.ws.onerror = () => this.onState('signaling-error');
  }
  async flushIce() { for (const c of this.iceQueue.splice(0)) await this.pc.addIceCandidate(c).catch(() => {}); }
  rawSend(m) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ roomId: this.roomId, from: this.peerId, to: this.remoteId, ...m })); }
  send(m) { if (this.ws?.readyState === 1) this.rawSend(m); else this.wsQueue.push(m); }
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
  close() { this.closed = true; clearTimeout(this.timer); try { this.channel?.close(); } catch {} try { this.pc.close(); } catch {} try { this.ws?.close(); } catch {} }
}
