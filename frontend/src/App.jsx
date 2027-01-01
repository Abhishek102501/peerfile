import React,{useRef,useState} from 'react';
import {buildManifest,Bitmap,rarestFirst,availabilityFromPeers,sha256Hex,saveResume,loadResume} from './lib/chunks.mjs';
import {PeerLink} from './lib/peer.mjs';
const API=import.meta.env.VITE_API_URL||'http://localhost:8080';
const WS=import.meta.env.VITE_WS_URL||'ws://localhost:8080/ws/signaling';
export default function App(){
 const [peerId]=useState(()=>crypto.randomUUID().slice(0,8));
 const [room,setRoom]=useState(null); const [roomInput,setRoomInput]=useState('');
 const [progress,setProgress]=useState(0); const [log,setLog]=useState([]);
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
  const blob=new Blob(parts,{type:manifest.mimeType});
  const hash=await sha256Hex(await blob.arrayBuffer());
  say(hash===manifest.fileSha256?'✅ File verified SHA-256':'❌ File hash mismatch');
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=manifest.name;a.click(); }
 return <main><h1>PeerFile</h1><p>P2P file distribution — bytes flow peer-to-peer over WebRTC, tracker only introduces peers. Your peer id: <code>{peerId}</code></p>
  <div className="card"><h2>Share a file</h2><input type="file" onChange={share}/>
  {room&&<p>Room code: <code>{room.roomId}</code></p>}</div>
  <div className="card"><h2>Receive</h2><input placeholder="ROOM CODE" value={roomInput} onChange={e=>setRoomInput(e.target.value)}/> <button onClick={join}>Join & download</button>
  <progress value={progress} max="100"/><p>{progress}%</p></div>
  <div className="card log">{log.join('\n')}</div></main>;
}
