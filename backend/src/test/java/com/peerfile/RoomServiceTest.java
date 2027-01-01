package com.peerfile;
import com.peerfile.model.Models.*; import com.peerfile.service.RoomService;
import org.junit.jupiter.api.Test; import java.time.Instant; import java.util.*;
import static org.junit.jupiter.api.Assertions.*;
class RoomServiceTest {
 FileManifest manifest(){ return new FileManifest("f1","a.bin",524288,"application/octet-stream",262144,"abc",
  List.of(new ChunkMeta(0,262144,"h0"),new ChunkMeta(1,262144,"h1")),Instant.now()); }
 @Test void createAndJoin(){ var s=new RoomService(); Room r=s.create(new CreateRoomRequest("seed",manifest()));
  assertEquals(1,r.peers().size()); assertEquals(List.of(0,1),r.peers().get(0).haveChunks());
  Room j=s.join(r.roomId(),new JoinRoomRequest("leecher")); assertEquals(2,j.peers().size()); }
 @Test void rarestFirstOrdersByAvailability(){ assertEquals(List.of(2,1,0),
  RoomService.rarestFirst(List.of(0,1,2),Map.of(0,5,1,2,2,1))); }
 @Test void unknownRoomThrows(){ assertThrows(NoSuchElementException.class,()->new RoomService().get("NOPE")); }
}
