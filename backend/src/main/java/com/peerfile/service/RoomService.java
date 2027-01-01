package com.peerfile.service;
import com.peerfile.model.Models.*; import org.springframework.stereotype.Service;
import java.time.Instant; import java.util.*; import java.util.concurrent.*;
@Service public class RoomService {
 private final Map<String,Room> rooms=new ConcurrentHashMap<>();
 public Room create(CreateRoomRequest r){ String id=UUID.randomUUID().toString().substring(0,8).toUpperCase();
  Room room=new Room(id,r.manifest(),new CopyOnWriteArrayList<>(List.of(new Peer(r.peerId(),Instant.now(),allChunks(r.manifest())))),Instant.now());
  rooms.put(id,room); return room; }
 public Room join(String id,JoinRoomRequest r){ Room room=get(id);
  room.peers().removeIf(p->p.peerId().equals(r.peerId()));
  room.peers().add(new Peer(r.peerId(),Instant.now(),List.of())); return room; }
 public Room get(String id){ Room r=rooms.get(id.toUpperCase()); if(r==null) throw new NoSuchElementException("Room not found: "+id); return r; }
 public void updateHave(String id,String peerId,List<Integer> have){ Room room=get(id);
  room.peers().replaceAll(p->p.peerId().equals(peerId)?new Peer(peerId,p.joinedAt(),List.copyOf(have)):p); }
 public void leave(String id,String peerId){ Room r=rooms.get(id.toUpperCase()); if(r!=null) r.peers().removeIf(p->p.peerId().equals(peerId)); }
 public int roomCount(){return rooms.size();}
 private List<Integer> allChunks(FileManifest m){ return m.chunks().stream().map(ChunkMeta::index).toList(); }
 /** Rarest-first: order missing chunks by ascending peer availability, tie-break by index. */
 public static List<Integer> rarestFirst(Collection<Integer> missing, Map<Integer,Integer> availability){
  return missing.stream().sorted(Comparator.comparingInt((Integer i)->availability.getOrDefault(i,0)).thenComparingInt(i->i)).toList(); }
}
