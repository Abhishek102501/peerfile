import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { buildManifest, Bitmap, assignChunks, sha256Hex, saveResume, loadResume, clearResume, expireResume, validateRoom, formatBytes, openableType, ROOM_CODE_RE } from './lib/chunks.mjs';
import { PeerLink, registerPresence } from './lib/peer.mjs';
import { chunkStore } from './lib/storage.mjs';

const API = (import.meta.env.VITE_API_URL || 'http://localhost:8080').replace(/\/$/, '');
const WS = import.meta.env.VITE_WS_URL || 'ws://localhost:8080/ws/signaling';
const WINDOW = 4; // parallel in-flight chunk requests per peer
const MAX_PARTIAL_PEERS = 8; // fellow receivers to trade chunks with

const WAKE_MS = 75000; // free-tier cold start can take about a minute
const HAVE_EVERY_MS = 5000; // progress reports to the tracker, batched

async function api(path, { timeoutMs = 20000, onSlow, signal, token, ...opts } = {}) {
  const ctl = new AbortController(); let timedOut = false;
  const abort = () => ctl.abort();
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => { timedOut = true; abort(); }, timeoutMs);
  const slow = onSlow && setTimeout(onSlow, 4000);
  try {
    const headers = { 'Content-Type': 'application/json' }; if (token) headers['X-Peer-Token'] = token;
    const r = await fetch(API + path, { ...opts, headers, signal: ctl.signal });
    const text = await r.text(); let body = null; try { body = JSON.parse(text); } catch {}
    if (!r.ok) throw Object.assign(new Error(body?.error || body?.message || ('Tracker error ' + r.status)), { status: r.status, code: body?.code });
    return body;
  } catch (e) {
    if (e.status) throw e;
    if (signal?.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
    throw new Error(timedOut ? 'Tracker did not answer in ' + Math.round(timeoutMs / 1000) + 's — it may be offline. Try again.'
      : 'Cannot reach tracker at ' + API + ' — backend may be asleep (free tier) or offline. Retry in ~30s.');
  } finally { clearTimeout(timer); clearTimeout(slow); signal?.removeEventListener('abort', abort); }
}
const mimeByExt = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', mp4: 'video/mp4', mp3: 'audio/mpeg', txt: 'text/plain', zip: 'application/zip', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };

export default function App() {
  const [peerId] = useState(() => crypto.randomUUID().slice(0, 8));
  const [token] = useState(() => crypto.randomUUID()); // secret; proves we own peerId
  const [shares, setShares] = useState([]); // {roomId,file,qr}
  const [roomInput, setRoomInput] = useState(() => new URLSearchParams(location.search).get('room')?.toUpperCase() || '');
  const [progress, setProgress] = useState(0);
  const [log, setLog] = useState([]);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('idle');
  const [mode, setMode] = useState('p2p'); // 'p2p' | 'relay' (tracker fallback)
  const [speed, setSpeed] = useState(0);
  const [download, setDownload] = useState(null);
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const [history, setHistory] = useState(() => { try { return JSON.parse(localStorage.getItem('peerfile:history') || '[]'); } catch { return []; } });
  const linksRef = useRef(new Map()); // remoteId -> PeerLink
  const pollRef = useRef(new Map()); // roomId -> interval, one per shared file
  const joinRef = useRef(null); // AbortController of a pending join
  const presenceRef = useRef(new Map());
  const dlRef = useRef(null); // current download state
  const recvRef = useRef(new Map()); // roomId -> download we take part in (running, or done and sharing)
  const leavingRef = useRef(new Map()); // roomId -> pending leave request
  const [uploaded, setUploaded] = useState(0);
  const urlRef = useRef(null);
  const say = m => setLog(l => [m, ...l].slice(0, 40));
  const fail = e => { setError(e.message || String(e)); say('⚠️ ' + (e.message || e)); };

  const slowNotice = () => say('Tracker is slow to answer — it may be waking up, this can take about a minute…');

  useEffect(() => {
    api('/api/health', { timeoutMs: WAKE_MS }).catch(() => {}); // wake a sleeping tracker before it is needed
    const keep = expireResume(); if (keep) chunkStore.purge(keep);
    const bye = e => { if (e.persisted) return;
      for (const id of [...presenceRef.current.keys(), ...recvRef.current.keys()]) leaveRequest(id, true); };
    addEventListener('pagehide', bye);
    return () => {
      removeEventListener('pagehide', bye); joinRef.current?.abort();
      for (const t of pollRef.current.values()) clearInterval(t);
      for (const dl of [...recvRef.current.values()]) leaveRoom(dl);
      for (const l of linksRef.current.values()) l.close();
      for (const r of presenceRef.current.values()) r();
    };
  }, []);
  function leaveRequest(roomId, keepalive = false) {
    return fetch(API + '/api/rooms/' + roomId + '/peers/' + peerId, { method: 'DELETE', headers: { 'X-Peer-Token': token }, keepalive, signal: keepalive ? undefined : AbortSignal.timeout(5000) }).catch(() => {});
  }
  function addHistory(entry) {
    setHistory(h => { const next = [{ ...entry, at: new Date().toISOString() }, ...h].slice(0, 20); try { localStorage.setItem('peerfile:history', JSON.stringify(next)); } catch {} return next; });
  }

  async function shareFiles(files) {
    setError('');
    for (const file of files) {
      try {
        setBusy(true); say('Hashing ' + file.name + ' (' + formatBytes(file.size) + ')…');
        const manifest = await buildManifest(file);
        const room = await api('/api/rooms', { method: 'POST', timeoutMs: WAKE_MS, onSlow: slowNotice, body: JSON.stringify({ peerId, token, manifest }) });
        const bad = validateRoom(room); if (bad) throw new Error(bad);
        const link = location.origin + location.pathname + '?room=' + room.roomId;
        const qr = await QRCode.toDataURL(link, { width: 160, margin: 1 }).catch(() => null);
        setShares(s => [...s, { roomId: room.roomId, name: file.name, size: file.size, type: file.type, link, qr }]);
        // Register on signaling NOW (not on first poll), so a receiver's offer
        // never races an unregistered sender. Tracker already lists the
        // creator as having every chunk.
        startPresence(room.roomId, file, manifest);
        say('Room ' + room.roomId + ' for ' + file.name + ' — waiting for peers…');
        addHistory({ kind: 'share', name: file.name, size: file.size, roomId: room.roomId });
        seedPoll(room.roomId, file, manifest);
      } catch (e) { fail(e); } finally { setBusy(false); }
    }
  }
  function startPresence(roomId, file, manifest) {
    presenceRef.current.get(roomId)?.();
    presenceRef.current.set(roomId, registerPresence({ roomId, peerId, token, signalingUrl: WS,
      onIncoming: id => seedTo(roomId, file, manifest, id) }));
  }
  function seedTo(roomId, file, manifest, otherId) {
    const key = roomId + ':' + otherId;
    if (otherId === peerId || linksRef.current.has(key)) return;
    say('Peer ' + otherId + ' joined ' + roomId + ', connecting…');
    const link = new PeerLink({ roomId, peerId, token, remoteId: otherId, signalingUrl: WS,
      onState: s => setStatus(s), onError: e => say('⚠️ ' + e.message),
      onNotice: e => say('⚠️ ' + e.message),
      onDirect: () => setMode('p2p'),
      onRelayMode: () => { setMode('relay'); say('🔁 Relay mode via tracker (direct WebRTC unavailable) — seeding ' + file.name); },
      onOpen: () => say('Seeding ' + file.name + ' to ' + otherId + (link.relay ? ' via relay' : ' peer-to-peer')),
      onChunk: async m => { if (m.type === 'want' && Number.isInteger(m.index)) await link.sendChunk(file, manifest, m.index); } });
    linksRef.current.set(key, link);
  }
  function seedPoll(roomId, file, manifest) {
    let running = false; // a slow tracker must not stack up polls
    const missed = new Map(); // link key -> polls since the peer left
    clearInterval(pollRef.current.get(roomId));
    pollRef.current.set(roomId, setInterval(async () => {
      if (running) return; running = true;
      try {
        const ids = await api('/api/rooms/' + roomId + '/peers');
        if (!Array.isArray(ids)) return;
        if (!ids.includes(peerId)) { // removed after a long outage: come back as seeder
          await api('/api/rooms/' + roomId + '/join', { method: 'POST', body: JSON.stringify({ peerId, token }) });
          await api('/api/rooms/' + roomId + '/peers/' + peerId + '/have', { method: 'PUT', token, body: JSON.stringify(manifest.chunks.map(c => c.index)) });
          presenceRef.current.get(roomId)?.reregister(); say('Back online — still seeding ' + file.name);
        }
        for (const id of ids) seedTo(roomId, file, manifest, id);
        for (const [key, link] of linksRef.current) {
          if (link.roomId !== roomId || ids.includes(link.remoteId)) { missed.delete(key); continue; }
          // Two polls in a row: a quick leave + rejoin must keep its link.
          const n = (missed.get(key) || 0) + 1; missed.set(key, n);
          if (n >= 2 && link.channel?.readyState !== 'open') { link.close(); linksRef.current.delete(key); missed.delete(key); }
        }
      } catch (e) {
        // Tracker restarted (deploy/free-tier sleep): in-memory room gone.
        // Recreate it with the SAME code so receivers can re-join. Any other
        // failure (offline, timeout) is transient: recreating would leak rooms.
        if (e.code !== 'ROOM_NOT_FOUND') return;
        try {
          const room = await api('/api/rooms', { method: 'POST', body: JSON.stringify({ peerId, token, manifest, roomId }) });
          if (room.roomId === roomId) { startPresence(roomId, file, manifest); say('Tracker restarted — room ' + roomId + ' recreated, still seeding ' + file.name); }
        } catch { /* keep polling quietly */ }
      } finally { running = false; }
    }, 2000));
  }

  async function join() {
    const code = roomInput.trim().toUpperCase();
    setError(''); setDownload(null); setProgress(0); setPaused(false); setMode('p2p');
    if (!ROOM_CODE_RE.test(code)) { fail(new Error('Enter a valid room code (6–12 letters/digits).')); return; }
    if (dlRef.current?.active) { fail(new Error('A download is already running — cancel it first.')); return; }
    if (presenceRef.current.has(code)) { fail(new Error('You are sharing this file from this tab — open the code on another device.')); return; }
    setBusy(true); setStatus('contacting tracker…'); say('Contacting tracker…');
    const ctl = joinRef.current = new AbortController();
    const stopIfCancelled = () => { if (ctl.signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true }); };
    try {
      const before = recvRef.current.get(code); if (before) leaveRoom(before);
      await leavingRef.current.get(code); // a late leave must not undo this join
      const room = await api('/api/rooms/' + code + '/join', { method: 'POST', timeoutMs: WAKE_MS, onSlow: slowNotice, signal: ctl.signal, body: JSON.stringify({ peerId, token }) });
      const bad = validateRoom(room); if (bad) throw new Error(bad);
      const manifest = room.manifest;
      const seeds = (room.peers || []).filter(p => p.peerId !== peerId && (p.haveChunks || []).length > 0);
      if (manifest.chunks.length && !seeds.length) leaveLater(room.roomId);
      if (manifest.chunks.length && !seeds.length)
        throw new Error('Room found, but no sender is seeding (sender tab closed/refreshed?). Ask them to re-share and keep the tab open.');
      say('Joined ' + room.roomId + ': ' + manifest.name + ' (' + formatBytes(manifest.size) + ', ' + manifest.chunks.length + ' chunks)');
      // Resume: bitmap + IndexedDB bytes must agree, else re-fetch missing bytes.
      const bitmap = loadResume(manifest.fileId, manifest.chunks.length);
      const have = new Map();
      for (const i of Array.from({ length: manifest.chunks.length }, (_, i) => i).filter(i => bitmap.has(i))) {
        const data = await chunkStore.get(manifest.fileId, i);
        if (data) have.set(i, data); else bitmap.bits[i >> 3] &= ~(1 << (i & 7));
      }
      if (ctl.signal.aborted) { leaveLater(room.roomId); stopIfCancelled(); }
      const rank = crypto.getRandomValues(new Uint32Array(Math.min(manifest.chunks.length, 16384)));
      const dl = { active: true, roomId: room.roomId, lastHave: 0, links: new Map(), manifest, bitmap, have, blob: null,
        rank: manifest.chunks.map((_, i) => rank[i % rank.length]), inflight: new Map(), retries: new Map(), deadPeers: new Set(),
        paused: false, started: Date.now(), lastProgress: Date.now(), bytes: [...have.values()].reduce((a, d) => a + d.byteLength, 0) };
      dlRef.current = dl; recvRef.current.set(dl.roomId, dl); setUploaded(0);
      dl.presence = registerPresence({ roomId: dl.roomId, peerId, token, signalingUrl: WS,
        onIncoming: id => addLink(dl, { peerId: id, haveChunks: [] }, false), onLost: () => rejoin(dl) });
      setProgress(manifest.chunks.length ? Math.round(bitmap.count() / manifest.chunks.length * 100) : 100);
      if (bitmap.complete()) { dl.active = false; await finish(dl); return; }
      connectPeers(dl, room);
      dl.watchdog = setInterval(() => watch(dl), 4000);
    } catch (e) {
      if (e.cancelled) return; // cancel() already updated the UI
      fail(e); setStatus('failed'); if (dlRef.current) dlRef.current.active = false;
    } finally { if (joinRef.current === ctl) { joinRef.current = null; setBusy(false); } }
  }
  /** Re-request lost chunks, drop silent peers, find new ones, give up when alone. */
  async function watch(dl) {
    if (!dl.active || dl.paused) return;
    const now = Date.now(); const silent = new Set();
    for (const [i, f] of dl.inflight) { // still receiving on that link = slow, not lost
      if (now - Math.max(f.at, f.link.lastRx) > (f.link.relay ? 15000 : 8000)) { dl.inflight.delete(i); silent.add(f.link); }
    }
    for (const link of silent) { link.strikes = (link.strikes || 0) + 1; if (link.strikes >= 3 && dl.links.size > 1) dropLink(dl, link); }
    if (silent.size || !dl.inflight.size) {
      try { // also recovers from a tracker restart: sender recreates the room with the same code
        const cur = await api('/api/rooms/' + dl.roomId + '/join', { method: 'POST', body: JSON.stringify({ peerId, token }) });
        if (!dl.active) return;
        connectPeers(dl, cur);
      } catch { /* room may not be back yet; next tick retries */ }
      if (!dl.active) return;
      const missing = dl.bitmap.missing();
      const hope = [...dl.links.values()].some(l => l.isOpen() && (l.full || missing.some(i => l.have.has(i))));
      if (!hope && Date.now() - dl.lastProgress > 60000) { giveUp(dl, new Error('Nobody in the room has the missing parts. Ask the sender to open their tab, then retry.')); return; }
    }
    pump(dl);
  }
  /** Tracker forgot us while sharing/downloading: join again, keep our chunks listed. */
  async function rejoin(dl) {
    if (dl.rejoining) return; dl.rejoining = true;
    for (let n = 0; n < 24 && recvRef.current.get(dl.roomId) === dl; n++) {
      try {
        await api('/api/rooms/' + dl.roomId + '/join', { method: 'POST', body: JSON.stringify({ peerId, token }) });
        reportHave(dl, true); dl.presence.reregister(); break;
      } catch { await new Promise(r => setTimeout(r, 5000)); }
    }
    dl.rejoining = false;
  }
  function connectPeers(dl, room) {
    const n = dl.manifest.chunks.length; let partial = [...dl.links.values()].filter(l => !l.full).length;
    for (const p of room.peers || []) {
      if (p.peerId === peerId || dl.links.has(p.peerId)) continue;
      const full = (p.haveChunks || []).length >= n;
      if (!full && (dl.deadPeers.has(p.peerId) || partial++ >= MAX_PARTIAL_PEERS)) continue;
      addLink(dl, p, true);
    }
  }
  /** One link per peer, used both ways: we request from it and serve it. */
  function addLink(dl, peer, initiate) {
    const id = peer.peerId, key = dl.roomId + ':' + id;
    if (id === peerId || dl.links.has(id) || recvRef.current.get(dl.roomId) !== dl) return;
    const link = new PeerLink({ roomId: dl.roomId, peerId, token, remoteId: id, signalingUrl: WS,
      onState: s => { if (dl.active && dlRef.current === dl) setStatus(s); },
      onNotice: e => { if (link.full) say('⚠️ ' + e.message); },
      onError: e => dropLink(dl, link, e),
      onDead: () => { if (!link.full) dl.deadPeers.add(id); dropLink(dl, link); },
      // Relay costs tracker bandwidth: only towards a peer with the whole file,
      // and only when no such peer is reachable already.
      canRelay: () => dl.active && link.full && ![...dl.links.values()].some(l => l !== link && l.full && l.isOpen()),
      onDirect: () => { setMode('p2p'); link.tell(dl.blob ? { type: 'have', all: true } : { type: 'have', bits: dl.bitmap.serialize() }); },
      onRelayMode: reason => { dropRequests(dl, link); if (!dl.active) return;
        setMode('relay'); say('🔁 Relay mode via tracker (' + reason + ') — chunks still SHA-256 verified'); },
      onOpen: () => { if (dl.active) say('Connected to ' + id + (link.relay ? ' via relay' : ' peer-to-peer') + (link.full ? ' — downloading (rarest-first)' : ' — trading chunks')); pump(dl); },
      onChunk: m => {
        if (m.type === 'chunk-data') return onChunkData(dl, link, m);
        if (m.type === 'want') return serve(dl, link, m.index);
        if (m.type === 'have') {
          if (m.all) link.full = true;
          else if (typeof m.bits === 'string') { try { link.have = Bitmap.deserialize(m.bits, dl.bitmap.n); } catch {} }
          else if (Number.isInteger(m.index)) link.have.set(m.index);
          pump(dl);
        }
      } });
    link.full = (peer.haveChunks || []).length >= dl.manifest.chunks.length;
    link.have = new Bitmap(dl.manifest.chunks.length); for (const i of peer.haveChunks || []) link.have.set(i);
    dl.links.set(id, link); linksRef.current.set(key, link);
    if (initiate) link.connect().catch(e => dropLink(dl, link, e));
  }
  async function serve(dl, link, index) {
    if (!Number.isInteger(index) || !dl.bitmap.has(index)) return;
    if (!link.served) { link.served = true; say('⬆ Uploading ' + dl.manifest.name + ' to ' + link.remoteId); }
    try {
      if (dl.blob) await link.sendChunk(dl.blob, dl.manifest, index);
      else if (dl.have.has(index)) await link.sendBytes(index, new Uint8Array(dl.have.get(index)));
      else return;
      if (dlRef.current === dl) setUploaded(u => u + dl.manifest.chunks[index].size);
    } catch { /* link went away; the other side re-requests elsewhere */ }
  }
  function dropRequests(dl, link) { for (const [i, f] of dl.inflight) if (f.link === link) dl.inflight.delete(i); }
  function dropLink(dl, link, err) {
    if (dl.links.get(link.remoteId) !== link) return;
    dl.links.delete(link.remoteId); linksRef.current.delete(dl.roomId + ':' + link.remoteId);
    link.close(); dropRequests(dl, link);
    if (!dl.active) return;
    if (err && !dl.links.size) giveUp(dl, err); else pump(dl);
  }
  function giveUp(dl, err) { fail(err); leaveRoom(dl); if (dlRef.current === dl) { setStatus('failed — tap Join & download to retry'); setBusy(false); } }
  function leaveLater(roomId) {
    const p = leaveRequest(roomId).finally(() => { if (leavingRef.current.get(roomId) === p) leavingRef.current.delete(roomId); });
    leavingRef.current.set(roomId, p);
  }
  /** Stop downloading/sharing this file and tell the tracker we are gone. */
  function leaveRoom(dl) {
    dl.active = false; clearInterval(dl.watchdog); dl.inflight.clear();
    for (const l of dl.links.values()) { l.close(); linksRef.current.delete(dl.roomId + ':' + l.remoteId); }
    dl.links.clear(); dl.presence?.();
    if (recvRef.current.get(dl.roomId) === dl) { recvRef.current.delete(dl.roomId); leaveLater(dl.roomId); }
  }
  function pump(dl) {
    if (!dl.active || dl.paused) return;
    // Only this download's links: others belong to earlier downloads or shares.
    const links = [...dl.links.values()].filter(l => l.isOpen()).map(link => ({ link, load: 0, has: i => link.full || link.have.has(i) }));
    for (const f of dl.inflight.values()) { const l = links.find(x => x.link === f.link); if (l) l.load++; }
    if (!links.some(l => l.load < WINDOW)) return;
    for (const [i, link] of assignChunks(dl.bitmap.missing().filter(i => !dl.inflight.has(i)), links, WINDOW, dl.rank)) {
      dl.inflight.set(i, { at: Date.now(), link }); link.request(i);
    }
  }
  async function onChunkData(dl, link, m) {
    if (!dl.active || m.type !== 'chunk-data') return;
    const { manifest, bitmap } = dl;
    if (!manifest.chunks[m.index] || bitmap.has(m.index)) { dl.inflight.delete(m.index); pump(dl); return; } // duplicate
    const hash = await sha256Hex(m.data);
    dl.inflight.delete(m.index);
    if (!dl.active || bitmap.has(m.index)) { pump(dl); return; } // arrived twice while hashing
    if (hash !== manifest.chunks[m.index].sha256) {
      const r = (dl.retries.get(m.index) || 0) + 1; dl.retries.set(m.index, r);
      if (r > 5) { giveUp(dl, new Error('Chunk ' + m.index + ' keeps failing verification.')); return; }
      link.bad = (link.bad || 0) + 1; if (link.bad >= 3 && dl.links.size > 1) dropLink(dl, link);
      say('Bad chunk ' + m.index + ', re-requesting (' + r + ')'); pump(dl); return;
    }
    dl.have.set(m.index, m.data); bitmap.set(m.index); saveResume(manifest.fileId, bitmap);
    chunkStore.put(manifest.fileId, m.index, m.data);
    dl.bytes += m.data.byteLength; dl.lastProgress = Date.now(); link.strikes = 0;
    for (const l of dl.links.values()) l.tell({ type: 'have', index: m.index });
    const secs = Math.max(1, (Date.now() - dl.started) / 1000);
    setSpeed(dl.bytes / secs);
    setProgress(Math.round(bitmap.count() / manifest.chunks.length * 100));
    reportHave(dl, false);
    if (bitmap.complete()) { dl.active = false; clearInterval(dl.watchdog); await finish(dl); }
    else pump(dl);
  }
  /** Batched: one report per chunk cost O(chunks²) tracker traffic. */
  function reportHave(dl, force) {
    const now = Date.now(); if (!force && now - dl.lastHave < HAVE_EVERY_MS) return;
    dl.lastHave = now;
    api('/api/rooms/' + dl.roomId + '/peers/' + peerId + '/have', { method: 'PUT', token, body: JSON.stringify(dl.manifest.chunks.map(c => c.index).filter(i => dl.bitmap.has(i))) }).catch(() => {});
  }
  async function finish(dl) {
    const { manifest, have } = dl;
    const parts = manifest.chunks.map(c => have.get(c.index));
    if (parts.some(p => !p) && manifest.chunks.length) { giveUp(dl, new Error('Missing chunk bytes — download incomplete.')); return; }
    const ext = (manifest.name.split('.').pop() || '').toLowerCase();
    const claimed = (manifest.mimeType && manifest.mimeType !== 'application/octet-stream') ? manifest.mimeType : mimeByExt[ext];
    const openable = openableType(claimed); // sender-controlled: never trust for HTML/SVG
    const blob = new Blob(parts, { type: openable || 'application/octet-stream' });
    const hash = await sha256Hex(await blob.arrayBuffer());
    if (hash !== manifest.fileSha256) { forget(manifest); giveUp(dl, new Error('File hash mismatch — not saved. Retry the download.')); return; }
    // Saved chunks did their job; from now on others are served from the Blob.
    dl.blob = blob; have.clear(); forget(manifest);
    if (manifest.chunks.length) { for (const l of dl.links.values()) l.tell({ type: 'have', all: true }); reportHave(dl, true); } else leaveRoom(dl);
    say('✅ File verified SHA-256 — tap Save / Open below');
    setProgress(100); setStatus('complete');
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(blob); urlRef.current = url;
    setDownload({ url, name: manifest.name, size: blob.size, openable: !!openable, roomId: manifest.chunks.length ? dl.roomId : null });
    addHistory({ kind: 'receive', name: manifest.name, size: blob.size });
    try { const a = document.createElement('a'); a.href = url; a.download = manifest.name; document.body.appendChild(a); a.click(); a.remove(); } catch {}
  }
  function forget(manifest) { clearResume(manifest.fileId); chunkStore.clear(manifest.fileId, manifest.chunks.length); }
  function stopSharing() {
    const dl = recvRef.current.get(download?.roomId); if (dl) leaveRoom(dl);
    setDownload(d => d && { ...d, roomId: null }); say('Stopped sharing ' + download.name);
  }
  function pauseResume() {
    const dl = dlRef.current; if (!dl) return;
    dl.paused = !dl.paused; setPaused(dl.paused); say(dl.paused ? 'Paused' : 'Resumed'); if (!dl.paused) pump(dl);
  }
  function cancel() {
    joinRef.current?.abort(); joinRef.current = null;
    const dl = dlRef.current; if (dl?.active) leaveRoom(dl);
    setStatus('cancelled'); setBusy(false);
    say('Cancelled. Partial chunks kept for resume.');
  }
  const eta = speed > 0 && dlRef.current ? Math.max(0, Math.round((dlRef.current.manifest.size - dlRef.current.bytes) / speed)) : null;

  return <main>
    <h1>PeerFile</h1>
    <p>P2P file distribution — bytes flow peer-to-peer over WebRTC, tracker only introduces peers. Keep the sender tab open until transfer completes. Your peer id: <code>{peerId}</code> · Status: <strong aria-live="polite">{status}</strong> · Mode: <strong>{mode === 'relay' ? '🔁 Relay via tracker (fallback)' : 'Peer-to-peer WebRTC'}</strong></p>
    {error && <div className="card error" role="alert">{error}</div>}
    <section className="card" aria-label="Share a file">
      <h2>Share a file</h2>
      <div className="drop" tabIndex="0" role="button" aria-label="Drop files or press Enter to choose"
        onClick={() => document.getElementById('file-input').click()}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') document.getElementById('file-input').click(); }}
        onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); shareFiles([...e.dataTransfer.files]); }}>
        Drag &amp; drop files here, or click to choose (multiple allowed)
      </div>
      <input id="file-input" type="file" multiple hidden onChange={e => shareFiles([...e.target.files])} />
      {shares.map(s => <div key={s.roomId} className="share">
        <p><strong>{s.name}</strong> ({formatBytes(s.size)}{s.type ? ', ' + s.type : ''})<br />
        Room code: <code>{s.roomId}</code>{' '}
        <button onClick={() => navigator.clipboard?.writeText(s.roomId)}>Copy code</button>{' '}
        <button onClick={() => navigator.clipboard?.writeText(s.link)}>Copy link</button></p>
        {s.qr && <img src={s.qr} alt={'QR code for room ' + s.roomId} width="160" height="160" />}
      </div>)}
    </section>
    <section className="card" aria-label="Receive a file">
      <h2>Receive</h2>
      <label>Room code <input placeholder="ROOM CODE" value={roomInput} onChange={e => setRoomInput(e.target.value.toUpperCase())}
        onKeyDown={e => { if (e.key === 'Enter') join(); }} autoComplete="off" /></label>{' '}
      <button onClick={join} disabled={busy}>Join &amp; download</button>{' '}
      <button onClick={pauseResume}>{paused ? 'Resume' : 'Pause'}</button>{' '}
      <button onClick={cancel}>Cancel</button>
      <progress value={progress} max="100" aria-label="Download progress" />
      <p>{progress}%{speed > 0 && progress < 100 ? ' · ' + formatBytes(speed) + '/s' + (eta !== null ? ' · ETA ' + eta + 's' : '') : ''}</p>
      {download && <div className="dl">
        <a className="save" href={download.url} download={download.name}>⬇ Save file</a>
        {download.openable && <a className="open" href={download.url} target="_blank" rel="noopener noreferrer">Open {download.name}</a>}
        <p>If auto-download was blocked, tap Save file.{download.openable ? ' On iPhone, Open then Share → Save to Files.' : ' This file type is save-only for your safety.'}</p>
        {download.roomId && <p>⬆ Helping others in this room download it while this tab is open{uploaded > 0 ? ' · ' + formatBytes(uploaded) + ' uploaded' : ''}. <button onClick={stopSharing}>Stop sharing</button></p>}
      </div>}
    </section>
    {history.length > 0 && <section className="card" aria-label="Transfer history">
      <h2>History</h2>
      <ul>{history.map((h, i) => <li key={i}>{h.kind === 'share' ? '📤' : '📥'} {h.name} ({formatBytes(h.size)}){h.roomId ? ' · ' + h.roomId : ''} · {new Date(h.at).toLocaleString()}</li>)}</ul>
      <button onClick={() => { setHistory([]); try { localStorage.removeItem('peerfile:history'); } catch {} }}>Clear history</button>
    </section>}
    <div className="card log" aria-live="polite">{log.join('\n')}</div>
  </main>;
}
