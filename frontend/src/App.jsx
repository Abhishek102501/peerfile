import React,{useRef,useState} from 'react';
import {buildManifest,Bitmap,rarestFirst,availabilityFromPeers,sha256Hex,saveResume,loadResume} from './lib/chunks.mjs';
import {PeerLink} from './lib/peer.mjs';
const API=import.meta.env.VITE_API_URL||'http://localhost:8080';
const WS=import.meta.env.VITE_WS_URL||'ws://localhost:8080/ws/signaling';
export default function App(){
 const [peerId]=useState(()=>crypto.randomUUID().slice(0,8));
 const [room,setRoom]=useState(null); const [roomInput,setRoomInput]=useState('');
 const [progress,setProgress]=useState(0); const [log,setLog]=useState([]); const [download,setDownload]=useState(null); const downloadUrlRef=useRef(null);
 const fileRef=useRef(null); const chunksRef=useRef(new Map()); const linkRef=useRef(null);
 const say=m=>setLog(l=>[m,...l].slice(0,30));
 async function share(e){ const file=e.target.files[0]; if(!file)return; fileRef.current=file;
  say('Hashing '+file.name+' …'); const manifest=await buildManifest(file);
  const r=await fetch(API+'/api/rooms',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({peerId,manifest})});
  const room=await r.json(); setRoom(room); say('Room '+room.roomId+' — share this code. Waiting for peer…');
  // seeder: answer chunk requests from whoever joins (poll for peer)
  const poll=setInterval(async()=>{ const cur=await (await fetch(API+'/api/rooms/'+room.roomId)).json();
   const other=cur.peers.find(p=>p.peerId!==peerId); if(!other)return; clearInterval(poll);
   say('Peer '+other.peerId+' joined, connecting…');
   linkRef.current=new PeerLink({roomId:room.roomId,peerId,remoteId:other.peerId,signalingUrl:WS,
    onOpen:()=>say('DataChannel open — seeding'),
    onChunk:async m=>{ if(m.type==='want'){ await linkRef.current.sendChunk(file,manifest,m.index); say('Sent chunk '+m.index); } }});
  },2000); }
 async function join(){ const r=await fetch(API+'/api/rooms/'+roomInput.trim().toUpperCase()+'/join',
   {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({peerId})});
  const room=await r.json(); setRoom(room); const manifest=room.manifest;
  const seed=room.peers.find(p=>p.peerId!==peerId); say('Joined '+room.roomId+': '+manifest.name);
  const bitmap=loadResume(manifest.fileId,manifest.chunks.length);
  const order=rarestFirst(bitmap.missing(),availabilityFromPeers(room.peers));
  let idx=0;
  linkRef.current=new PeerLink({roomId:room.roomId,peerId,remoteId:seed.peerId,signalingUrl:WS,
   onOpen:()=>{say('Connected, requesting '+order.length+' chunks (rarest-first)'); if(order.length)linkRef.current.request(order[idx]);},
   onChunk:async m=>{ if(m.type!=='chunk-data')return;
     const hash=await sha256Hex(m.data);
     if(hash!==manifest.chunks[m.index].sha256){say('Bad chunk '+m.index+', re-requesting');linkRef.current.request(m.index);return;}
     chunksRef.current.set(m.index,m.data); bitmap.set(m.index); saveResume(manifest.fileId,bitmap);
     setProgress(Math.round(bitmap.count()/manifest.chunks.length*100)); idx++;
     if(idx<order.length) linkRef.current.request(order[idx]); else finish(manifest); }});
  await linkRef.current.connect(); }
 async function finish(manifest){ const parts=manifest.chunks.map(c=>chunksRef.current.get(c.index));
  const ext=(manifest.name.split('.').pop()||'').toLowerCase();
  const mimeByExt={pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',mp4:'video/mp4',mp3:'audio/mpeg',txt:'text/plain',zip:'application/zip',doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xls:'application/vnd.ms-excel',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',ppt:'application/vnd.ms-powerpoint',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation'};
  const type=(manifest.mimeType&&manifest.mimeType!=='application/octet-stream')?manifest.mimeType:(mimeByExt[ext]||'application/octet-stream');
  const blob=new Blob(parts,{type});
  const hash=await sha256Hex(await blob.arrayBuffer());
  if(hash!==manifest.fileSha256){say('❌ File hash mismatch — not saved');return;}
  say('✅ File verified SHA-256 — tap Save / Open file below');
  if(downloadUrlRef.current)URL.revokeObjectURL(downloadUrlRef.current);
  const url=URL.createObjectURL(blob); downloadUrlRef.current=url; // keep alive until next file/page close
  setDownload({url,name:manifest.name,type,size:blob.size});
  try{const a=document.createElement('a');a.href=url;a.download=manifest.name;a.rel='noopener';document.body.appendChild(a);a.click();a.remove();}catch(e){/* manual button below */}
 }
 return <main><h1>PeerFile</h1><p>P2P file distribution — bytes flow peer-to-peer over WebRTC, tracker only introduces peers. Your peer id: <code>{peerId}</code></p>
  <div className="card"><h2>Share a file</h2><input type="file" onChange={share}/>
  {room&&<p>Room code: <code>{room.roomId}</code></p>}</div>
  <div className="card"><h2>Receive</h2><input placeholder="ROOM CODE" value={roomInput} onChange={e=>setRoomInput(e.target.value)}/> <button onClick={join}>Join & download</button>
  <progress value={progress} max="100"/><p>{progress}%</p>
  {download&&<div style={{marginTop:16,display:'flex',gap:12,flexWrap:'wrap'}}>
    <a href={download.url} download={download.name} style={{background:'#22c55e',color:'#fff',padding:'16px 22px',borderRadius:12,fontWeight:700,fontSize:18,textDecoration:'none'}}>⬇ Save file</a>
    <a href={download.url} target="_blank" rel="noopener noreferrer" style={{background:'#2563eb',color:'#fff',padding:'16px 22px',borderRadius:12,fontWeight:700,fontSize:18,textDecoration:'none'}}>Open {download.name}</a>
    <p style={{width:'100%',opacity:.8}}>If auto-download was blocked, tap Save file. On iPhone, Open then Share → Save to Files.</p></div>}</div>
  <div className="card log">{log.join('\n')}</div></main>;
}
