import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { buildManifest, Bitmap, rarestFirst, availabilityFromPeers, sha256Hex, saveResume, loadResume, validateRoom, formatBytes, ROOM_CODE_RE } from './lib/chunks.mjs';
import { PeerLink, registerPresence } from './lib/peer.mjs';
import { chunkStore } from './lib/storage.mjs';

const API = (import.meta.env.VITE_API_URL || 'http://localhost:8080').replace(/\/$/, '');
const WS = import.meta.env.VITE_WS_URL || 'ws://localhost:8080/ws/signaling';
const WINDOW = 4; // parallel in-flight chunk requests

async function api(path, opts) {
  let r;
  try { r = await fetch(API + path, { headers: { 'Content-Type': 'application/json' }, ...opts }); }
  catch { throw new Error('Cannot reach tracker at ' + API + ' — backend may be asleep (free tier) or offline. Retry in ~30s.'); }
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(body?.error || body?.message || ('Tracker error ' + r.status));
  return body;
}
const mimeByExt = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', mp4: 'video/mp4', mp3: 'audio/mpeg', txt: 'text/plain', zip: 'application/zip', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };

export default function App() {
  const [peerId] = useState(() => crypto.randomUUID().slice(0, 8));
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
  const pollRef = useRef(null); const presenceRef = useRef(new Map());
  const dlRef = useRef(null); // active download state
  const urlRef = useRef(null);
  const say = m => setLog(l => [m, ...l].slice(0, 40));
  const fail = e => { setError(e.message || String(e)); say('⚠️ ' + (e.message || e)); };

  useEffect(() => () => { clearInterval(pollRef.current); for (const l of linksRef.current.values()) l.close(); for (const r of presenceRef.current.values()) r(); }, []);
  function addHistory(entry) {
    setHistory(h => { const next = [{ ...entry, at: new Date().toISOString() }, ...h].slice(0, 20); try { localStorage.setItem('peerfile:history', JSON.stringify(next)); } catch {} return next; });
  }

  async function shareFiles(files) {
    setError('');
    for (const file of files) {
      try {
        setBusy(true); say('Hashing ' + file.name + ' (' + formatBytes(file.size) + ')…');
        const manifest = await buildManifest(file);
        const room = await api('/api/rooms', { method: 'POST', body: JSON.stringify({ peerId, manifest }) });
        const bad = validateRoom(room); if (bad) throw new Error(bad);
        const link = location.origin + location.pathname + '?room=' + room.roomId;
        const qr = await QRCode.toDataURL(link, { width: 160, margin: 1 }).catch(() => null);
        setShares(s => [...s, { roomId: room.roomId, name: file.name, size: file.size, type: file.type, link, qr }]);
        // Register on signaling NOW (not on first poll) and announce all chunks,
        // so a receiver's offer never races an unregistered sender.
        presenceRef.current.set(room.roomId, registerPresence({ roomId: room.roomId, peerId, signalingUrl: WS }));
        api('/api/rooms/' + room.roomId + '/peers/' + peerId + '/have', { method: 'PUT',
          body: JSON.stringify(manifest.chunks.map(c => c.index)) }).catch(() => {});
        say('Room ' + room.roomId + ' for ' + file.name + ' — waiting for peers…');
        addHistory({ kind: 'share', name: file.name, size: file.size, roomId: room.roomId });
        seedPoll(room.roomId, file, manifest);
      } catch (e) { fail(e); } finally { setBusy(false); }
    }
  }
  function seedPoll(roomId, file, manifest) {
    clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      try {
        const cur = await api('/api/rooms/' + roomId);
        if (validateRoom(cur)) return;
        for (const other of cur.peers.filter(p => p.peerId !== peerId)) {
          const key = roomId + ':' + other.peerId;
          if (linksRef.current.has(key)) continue;
          say('Peer ' + other.peerId + ' joined ' + roomId + ', connecting…');
          const link = new PeerLink({ roomId, peerId, remoteId: other.peerId, signalingUrl: WS,
            onState: s => setStatus(s), onError: e => say('⚠️ ' + e.message),
            onNotice: e => say('⚠️ ' + e.message),
            onRelayMode: () => { setMode('relay'); say('🔁 Relay mode via tracker (direct WebRTC unavailable) — seeding ' + file.name); },
            onOpen: () => say('Seeding ' + file.name + ' to ' + other.peerId + (link.relay ? ' via relay' : ' peer-to-peer')),
            onChunk: async m => { if (m.type === 'want' && Number.isInteger(m.index)) await link.sendChunk(file, manifest, m.index); } });
          linksRef.current.set(key, link);
        }
      } catch (e) {
        // Tracker restarted (deploy/free-tier sleep): in-memory room gone.
        // Recreate it with the SAME code so receivers can re-join.
        try {
          const room = await api('/api/rooms', { method: 'POST', body: JSON.stringify({ peerId, manifest, roomId }) });
          if (room.roomId === roomId) {
            presenceRef.current.get(roomId)?.(); presenceRef.current.delete(roomId);
            presenceRef.current.set(roomId, registerPresence({ roomId, peerId, signalingUrl: WS }));
            say('Tracker restarted — room ' + roomId + ' recreated, still seeding ' + file.name);
          }
        } catch { /* keep polling quietly */ }
      }
    }, 2000);
  }

  async function join() {
    const code = roomInput.trim().toUpperCase();
    setError(''); setDownload(null); setProgress(0); setPaused(false); setMode('p2p');
    if (!ROOM_CODE_RE.test(code)) { fail(new Error('Enter a valid room code (6–12 letters/digits).')); return; }
    if (dlRef.current?.active) { fail(new Error('A download is already running — cancel it first.')); return; }
    setBusy(true);
    try {
      const room = await api('/api/rooms/' + code + '/join', { method: 'POST', body: JSON.stringify({ peerId }) });
      const bad = validateRoom(room); if (bad) throw new Error(bad);
      const manifest = room.manifest;
      const seeds = (room.peers || []).filter(p => p.peerId !== peerId && (p.haveChunks || []).length > 0);
      if (manifest.chunks.length && !seeds.length)
        throw new Error('Room found, but no sender is seeding (sender tab closed/refreshed?). Ask them to re-share and keep the tab open.');
      say('Joined ' + room.roomId + ': ' + manifest.name + ' (' + formatBytes(manifest.size) + ', ' + manifest.chunks.length + ' chunks)');
      if (manifest.chunks.length === 0) { await finish(manifest, new Map()); return; }
      // Resume: bitmap + IndexedDB bytes must agree, else re-fetch missing bytes.
      const bitmap = loadResume(manifest.fileId, manifest.chunks.length);
      const have = new Map();
      for (const i of Array.from({ length: manifest.chunks.length }, (_, i) => i).filter(i => bitmap.has(i))) {
        const data = await chunkStore.get(manifest.fileId, i);
        if (data) have.set(i, data); else bitmap.bits[i >> 3] &= ~(1 << (i & 7));
      }
      const dl = { active: true, manifest, bitmap, have, inflight: new Map(), retries: new Map(), paused: false, started: Date.now(), bytes: [...have.values()].reduce((a, d) => a + d.byteLength, 0), seeds };
      dlRef.current = dl;
      setProgress(Math.round(bitmap.count() / manifest.chunks.length * 100));
      if (bitmap.complete()) { await finish(manifest, have); dl.active = false; return; }
      for (const seed of seeds) connectSeed(room, seed, dl);
      // Watchdog: re-request chunks stuck >20s (sender disconnect / lost request).
      dl.watchdog = setInterval(async () => {
        if (!dl.active || dl.paused) return;
        let stale = false;
        for (const [i, t] of dl.inflight) if (Date.now() - t > 8000) { dl.inflight.delete(i); stale = true; }
        if (stale || !dl.inflight.size) {
          // Recover from tracker restart: re-join room (sender recreates it
          // with same code), refresh seeds, then re-request missing chunks.
          try {
            const cur = await api('/api/rooms/' + code + '/join', { method: 'POST', body: JSON.stringify({ peerId }) });
            const seeds2 = (cur.peers || []).filter(p => p.peerId !== peerId && (p.haveChunks || []).length > 0);
            if (seeds2.length) { dl.seeds = seeds2;
              for (const seed of seeds2) if (!linksRef.current.has(cur.roomId + ':' + seed.peerId)) connectSeed(cur, seed, dl); }
          } catch { /* sender may not have recreated yet; next tick retries */ }
        }
        pump(dl);
      }, 5000);
    } catch (e) { fail(e); if (dlRef.current) dlRef.current.active = false; }
    finally { setBusy(false); }
  }
  function connectSeed(room, seed, dl) {
    const key = room.roomId + ':' + seed.peerId;
    linksRef.current.get(key)?.close();
    const link = new PeerLink({ roomId: room.roomId, peerId, remoteId: seed.peerId, signalingUrl: WS,
      onState: s => setStatus(s),
      onNotice: e => say('⚠️ ' + e.message),
      // Fatal (sender offline in relay, signaling dead): clear the running
      // flag so Join & download retries immediately, no Cancel needed.
      onError: e => { fail(e); stopDownload('failed — tap Join & download to retry'); },
      onRelayMode: reason => { setMode('relay');
        say('🔁 Relay mode via tracker (' + reason + ') — chunks still SHA-256 verified');
        dl.inflight.clear(); },
      onOpen: () => { say('Connected to ' + seed.peerId + (link.relay ? ' via relay' : ' peer-to-peer') + ' — downloading (rarest-first)'); pump(dl); },
      onChunk: m => onChunkData(dl, link, m) });
    linksRef.current.set(key, link);
    link.connect().catch(fail);
  }
  function pump(dl) {
    if (!dl.active || dl.paused) return;
    const open = [...linksRef.current.values()].filter(l => l.isOpen());
    if (!open.length) return;
    const missing = dl.bitmap.missing().filter(i => !dl.inflight.has(i));
    const order = rarestFirst(missing, availabilityFromPeers(dl.seeds));
    let n = 0;
    for (const i of order) {
      if (dl.inflight.size >= WINDOW) break;
      dl.inflight.set(i, Date.now());
      open[n++ % open.length].request(i);
    }
  }
  async function onChunkData(dl, link, m) {
    if (!dl.active || m.type !== 'chunk-data') return;
    const { manifest, bitmap } = dl;
    if (!manifest.chunks[m.index] || bitmap.has(m.index)) { dl.inflight.delete(m.index); return; } // duplicate
    const hash = await sha256Hex(m.data);
    dl.inflight.delete(m.index);
    if (hash !== manifest.chunks[m.index].sha256) {
      const r = (dl.retries.get(m.index) || 0) + 1; dl.retries.set(m.index, r);
      if (r > 5) { fail(new Error('Chunk ' + m.index + ' keeps failing verification.')); return; }
      say('Bad chunk ' + m.index + ', re-requesting (' + r + ')'); pump(dl); return;
    }
    dl.have.set(m.index, m.data); bitmap.set(m.index); saveResume(manifest.fileId, bitmap);
    chunkStore.put(manifest.fileId, m.index, m.data);
    dl.bytes += m.data.byteLength;
    const secs = Math.max(1, (Date.now() - dl.started) / 1000);
    setSpeed(dl.bytes / secs);
    setProgress(Math.round(bitmap.count() / manifest.chunks.length * 100));
    api('/api/rooms/' + roomInput.trim().toUpperCase() + '/peers/' + peerId + '/have', { method: 'PUT', body: JSON.stringify([...dl.have.keys()]) }).catch(() => {});
    if (bitmap.complete()) { dl.active = false; clearInterval(dl.watchdog); await finish(manifest, dl.have); }
    else pump(dl);
  }
  async function finish(manifest, have) {
    const parts = manifest.chunks.map(c => have.get(c.index));
    if (parts.some(p => !p) && manifest.chunks.length) { fail(new Error('Missing chunk bytes — download incomplete.')); return; }
    const ext = (manifest.name.split('.').pop() || '').toLowerCase();
    const type = (manifest.mimeType && manifest.mimeType !== 'application/octet-stream') ? manifest.mimeType : (mimeByExt[ext] || 'application/octet-stream');
    const blob = new Blob(parts, { type });
    const hash = await sha256Hex(await blob.arrayBuffer());
    if (hash !== manifest.fileSha256) { fail(new Error('File hash mismatch — not saved. Retry the download.')); return; }
    say('✅ File verified SHA-256 — tap Save / Open below');
    setProgress(100); setStatus('complete');
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(blob); urlRef.current = url;
    setDownload({ url, name: manifest.name, size: blob.size });
    addHistory({ kind: 'receive', name: manifest.name, size: blob.size });
    try { const a = document.createElement('a'); a.href = url; a.download = manifest.name; document.body.appendChild(a); a.click(); a.remove(); } catch {}
  }
  function pauseResume() {
    const dl = dlRef.current; if (!dl) return;
    dl.paused = !dl.paused; setPaused(dl.paused); say(dl.paused ? 'Paused' : 'Resumed'); if (!dl.paused) pump(dl);
  }
  function stopDownload(statusText) {
    const dl = dlRef.current; if (dl) { dl.active = false; clearInterval(dl.watchdog); dl.inflight.clear(); }
    setStatus(statusText); setBusy(false);
  }
  function cancel() {
    stopDownload('cancelled');
    for (const l of linksRef.current.values()) l.close(); linksRef.current.clear();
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
        <a className="open" href={download.url} target="_blank" rel="noopener noreferrer">Open {download.name}</a>
        <p>If auto-download was blocked, tap Save file. On iPhone, Open then Share → Save to Files.</p>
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
