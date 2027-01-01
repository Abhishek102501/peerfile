/** WebRTC DataChannel peer connection with signaling over tracker WebSocket. */
export class PeerLink{
 constructor({roomId,peerId,remoteId,signalingUrl,onChunk,onOpen,onLog}){
  this.roomId=roomId;this.peerId=peerId;this.remoteId=remoteId;this.onChunk=onChunk;this.onOpen=onOpen;this.onLog=onLog||(()=>{});
  this.pc=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});
  this.ws=new WebSocket(signalingUrl); this.channel=null;
  this.ws.onopen=()=>this.send({type:'register',roomId,from:peerId,to:remoteId});
  this.ws.onmessage=async e=>{const m=JSON.parse(e.data);
   if(m.type==='offer'){await this.pc.setRemoteDescription(m.payload);const a=await this.pc.createAnswer();await this.pc.setLocalDescription(a);this.send({type:'answer',roomId,from:peerId,to:remoteId,payload:a});}
   if(m.type==='answer') await this.pc.setRemoteDescription(m.payload);
   if(m.type==='ice'&&m.payload) try{await this.pc.addIceCandidate(m.payload);}catch{}};
  this.pc.onicecandidate=e=>{if(e.candidate)this.send({type:'ice',roomId,from:peerId,to:remoteId,payload:e.candidate});};
  this.pc.ondatachannel=e=>this.bind(e.channel);
 }
 send(m){if(this.ws.readyState===1)this.ws.send(JSON.stringify(m));}
 bind(ch){this.channel=ch;ch.binaryType='arraybuffer';ch.onopen=()=>this.onOpen?.();
  ch.onmessage=e=>{ if(typeof e.data==='string'){this.onChunk?.(JSON.parse(e.data));}
   else { const v=new DataView(e.data); const index=v.getUint32(0); this.onChunk?.({type:'chunk-data',index,data:e.data.slice(4)}); } };}
 async connect(){ const ch=this.pc.createDataChannel('peerfile',{ordered:true}); this.bind(ch);
  const offer=await this.pc.createOffer(); await this.pc.setLocalDescription(offer);
  // wait for signaling socket
  await new Promise(r=>{if(this.ws.readyState===1)r();else this.ws.addEventListener('open',r,{once:true});});
  this.send({type:'offer',roomId:this.roomId,from:this.peerId,to:this.remoteId,payload:offer}); }
 request(index){this.channel?.send(JSON.stringify({type:'want',index}));}
 async sendChunk(file,manifest,index){ const c=manifest.chunks[index]; const start=index*manifest.chunkSize;
  const buf=await file.slice(start,start+c.size).arrayBuffer();
  const framed=new Uint8Array(4+buf.byteLength); new DataView(framed.buffer).setUint32(0,index);
  framed.set(new Uint8Array(buf),4);
  while(this.channel.bufferedAmount>4*1024*1024) await new Promise(r=>setTimeout(r,50)); // backpressure
  this.channel.send(framed.buffer); }
 close(){this.channel?.close();this.pc.close();this.ws.close();}
}
