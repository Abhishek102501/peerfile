export const CHUNK_SIZE = 256 * 1024;
export function chunkPlan(size, chunkSize = CHUNK_SIZE) {
  if (!Number.isFinite(size) || size < 0) throw new Error('negative size');
  const n = size === 0 ? 0 : Math.ceil(size / chunkSize);
  return Array.from({ length: n }, (_, i) => ({ index: i, start: i * chunkSize, end: Math.min(size, (i + 1) * chunkSize), size: Math.min(chunkSize, size - i * chunkSize) }));
}
export async function sha256Hex(buffer) {
  const d = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export async function buildManifest(file, chunkSize = CHUNK_SIZE) {
  const plan = chunkPlan(file.size, chunkSize); const chunks = [];
  for (const c of plan) chunks.push({ index: c.index, size: c.size, sha256: await sha256Hex(await file.slice(c.start, c.end).arrayBuffer()) });
  const fileSha256 = await sha256Hex(await file.arrayBuffer());
  return { fileId: crypto.randomUUID(), name: file.name, size: file.size, mimeType: file.type || 'application/octet-stream', chunkSize, fileSha256, chunks, createdAt: new Date().toISOString() };
}
export function rarestFirst(missing, availability) {
  return [...missing].sort((a, b) => ((availability.get(a) ?? 0) - (availability.get(b) ?? 0)) || a - b);
}
export function availabilityFromPeers(peers) {
  const m = new Map();
  for (const p of peers || []) for (const i of p.haveChunks || []) m.set(i, (m.get(i) || 0) + 1);
  return m;
}
export class Bitmap {
  constructor(n) { this.n = n; this.bits = new Uint8Array(Math.ceil(n / 8)); }
  set(i) { if (i >= 0 && i < this.n) this.bits[i >> 3] |= 1 << (i & 7); }
  has(i) { return i >= 0 && i < this.n && !!(this.bits[i >> 3] & (1 << (i & 7))); }
  missing() { return Array.from({ length: this.n }, (_, i) => i).filter(i => !this.has(i)); }
  count() { return this.n - this.missing().length; }
  complete() { return this.missing().length === 0; }
  serialize() { let s = ''; for (const b of this.bits) s += String.fromCharCode(b); return btoa(s); }
  static deserialize(s, n) {
    const b = new Bitmap(n); const raw = atob(s);
    for (let i = 0; i < Math.min(raw.length, b.bits.length); i++) b.bits[i] = raw.charCodeAt(i);
    return b;
  }
}
export function saveResume(fileId, bitmap) { try { localStorage.setItem('peerfile:' + fileId, bitmap.serialize()); } catch {} }
export function loadResume(fileId, n) {
  try { const s = localStorage.getItem('peerfile:' + fileId); return s ? Bitmap.deserialize(s, n) : new Bitmap(n); }
  catch { return new Bitmap(n); }
}
/** Validate tracker responses before use — root cause of the old
 * "Cannot read properties of undefined (reading 'find')" crash was trusting
 * an error body ({error}) as a Room. Returns error string or null. */
export function validateRoom(room) {
  if (!room || typeof room !== 'object') return 'Empty response from tracker.';
  if (room.error) return room.error;
  if (!room.roomId || !Array.isArray(room.peers)) return 'Invalid room response from tracker.';
  const m = room.manifest;
  if (!m || !m.name || !Array.isArray(m.chunks) || typeof m.size !== 'number' || !m.fileSha256) return 'Invalid file manifest from tracker.';
  if (m.chunks.some((c, i) => c.index !== i || !(c.size > 0) || !/^[0-9a-f]{64}$/i.test(c.sha256 || ''))) return 'Corrupt chunk manifest.';
  if (m.chunks.reduce((a, c) => a + c.size, 0) !== m.size) return 'Manifest size mismatch.';
  return null;
}
export function formatBytes(n) {
  if (!Number.isFinite(n)) return '—';
  const u = ['B', 'KB', 'MB', 'GB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(i ? 1 : 0) + ' ' + u[i];
}
/** MIME type that is safe to open in a tab, or null. A blob: URL runs on OUR
 * origin, so HTML/SVG/XML from a sender would execute as PeerFile itself. */
const OPENABLE = /^(image\/(png|jpeg|gif|webp|avif|bmp)|video\/(mp4|webm|ogg|quicktime)|audio\/[a-z0-9.+-]+|application\/pdf|text\/plain)$/;
export function openableType(mimeType) {
  const t = String(mimeType || '').split(';')[0].trim().toLowerCase();
  return OPENABLE.test(t) ? t : null;
}
export const ROOM_CODE_RE = /^[A-Z0-9]{6,12}$/;
