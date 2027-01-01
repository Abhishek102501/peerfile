/** IndexedDB chunk persistence so resume survives page refresh with bytes,
 * not just a bitmap (old bug: bitmap said "have" but bytes were gone). */
const DB = 'peerfile', STORE = 'chunks';
function open() {
  return new Promise((res, rej) => {
    if (!('indexedDB' in globalThis)) return rej(new Error('IndexedDB unavailable'));
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode); const req = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); res(req?.result); };
    t.onerror = () => { db.close(); rej(t.error); };
  });
}
export const chunkStore = {
  async put(fileId, index, data) { try { await tx('readwrite', s => s.put(data, fileId + ':' + index)); } catch {} },
  async get(fileId, index) { try { return await tx('readonly', s => s.get(fileId + ':' + index)); } catch { return undefined; } },
  async clear(fileId, count) { try { await tx('readwrite', s => { for (let i = 0; i < count; i++) s.delete(fileId + ':' + i); }); } catch {} },
};
