export const CHUNK_SIZE=256*1024;
export function chunkPlan(size,chunkSize=CHUNK_SIZE){ if(size<0) throw new Error('negative size');
 const n=size===0?0:Math.ceil(size/chunkSize); return Array.from({length:n},(_,i)=>({index:i,start:i*chunkSize,end:Math.min(size,(i+1)*chunkSize),size:Math.min(chunkSize,size-i*chunkSize)})); }
export async function sha256Hex(buffer){ const d=await crypto.subtle.digest('SHA-256',buffer);
 return [...new Uint8Array(d)].map(b=>b.toString(16).padStart(2,'0')).join(''); }
export async function buildManifest(file,chunkSize=CHUNK_SIZE){ const plan=chunkPlan(file.size,chunkSize); const chunks=[];
 for(const c of plan){ const buf=await file.slice(c.start,c.end).arrayBuffer(); chunks.push({index:c.index,size:c.size,sha256:await sha256Hex(buf)}); }
 const fileSha256=await sha256Hex(await file.arrayBuffer());
 return {fileId:crypto.randomUUID(),name:file.name,size:file.size,mimeType:file.type||'application/octet-stream',chunkSize,fileSha256,chunks,createdAt:new Date().toISOString()}; }
/** Rarest-first scheduling: missing chunks sorted by fewest holders first. */
export function rarestFirst(missing,availability){ return [...missing].sort((a,b)=>((availability.get(a)??0)-(availability.get(b)??0))||a-b); }
export function availabilityFromPeers(peers){ const m=new Map();
 for(const p of peers) for(const i of p.haveChunks||[]) m.set(i,(m.get(i)||0)+1); return m; }
/** Received-chunk bitmap for resume. */
export class Bitmap{ constructor(n){this.bits=new Uint8Array(Math.ceil(n/8));this.n=n;}
 set(i){this.bits[i>>3]|=1<<(i&7);} has(i){return !!(this.bits[i>>3]&(1<<(i&7)));}
 missing(){return Array.from({length:this.n},(_,i)=>i).filter(i=>!this.has(i));}
 count(){return this.n-this.missing().length;} complete(){return this.missing().length===0;}
 serialize(){return btoa(String.fromCharCode(...this.bits));}
 static deserialize(s,n){const b=new Bitmap(n);b.bits=Uint8Array.from(atob(s),c=>c.charCodeAt(0));return b;} }
export function saveResume(fileId,bitmap){ try{localStorage.setItem('peerfile:'+fileId,bitmap.serialize());}catch{} }
export function loadResume(fileId,n){ try{const s=localStorage.getItem('peerfile:'+fileId);return s?Bitmap.deserialize(s,n):new Bitmap(n);}catch{return new Bitmap(n);} }
