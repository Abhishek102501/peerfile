package com.peerfile;
import com.peerfile.model.Models.*; import com.peerfile.service.RoomService;
import org.junit.jupiter.api.Test; import java.time.*; import java.util.*;
import static org.junit.jupiter.api.Assertions.*;
class RoomServiceTest {
 static final String H = "a".repeat(64);
 RoomService svc() { return new RoomService(2, 20); }
 FileManifest manifest() { return new FileManifest("f1","a.bin",524288,"application/octet-stream",262144,H,
  List.of(new ChunkMeta(0,262144,H), new ChunkMeta(1,262144,H)), Instant.now()); }
 @Test void createAndJoin() { var s = svc(); Room r = s.create(new CreateRoomRequest("seed", manifest()));
  assertEquals(10, r.roomId().length());
  assertEquals(1, r.peers().size()); assertEquals(List.of(0,1), r.peers().get(0).haveChunks());
  Room j = s.join(r.roomId(), new JoinRoomRequest("leecher")); assertEquals(2, j.peers().size());
  Room j2 = s.join(r.roomId(), new JoinRoomRequest("leecher")); assertEquals(2, j2.peers().size()); } // duplicate join idempotent
 @Test void seederRejoinPreservesHaveChunks() { var s = svc();
  Room r = s.create(new CreateRoomRequest("seed", manifest()));
  Room j = s.join(r.roomId(), new JoinRoomRequest("seed")); // sender re-join / own-room test
  assertEquals(List.of(0,1), j.peers().stream().filter(p -> p.peerId().equals("seed"))
    .findFirst().orElseThrow().haveChunks());
  assertTrue(s.hasPeer(r.roomId(), "seed")); assertFalse(s.hasPeer(r.roomId(), "ghost")); }
 @Test void rarestFirstOrdersByAvailability() { assertEquals(List.of(2,1,0),
  RoomService.rarestFirst(List.of(0,1,2), Map.of(0,5,1,2,2,1))); }
 @Test void unknownRoomThrows() { assertThrows(NoSuchElementException.class, () -> svc().get("NOPE")); }
 @Test void emptyFileManifestAccepted() { var s = svc();
  var m = new FileManifest("f2","empty.txt",0,"text/plain",262144,H,List.of(),Instant.now());
  assertNotNull(s.create(new CreateRoomRequest("seed", m)).roomId()); }
 @Test void inconsistentManifestRejected() { var s = svc();
  var bad = new FileManifest("f3","a.bin",999,"application/octet-stream",262144,H,
    List.of(new ChunkMeta(0,262144,H)), Instant.now());
  assertThrows(IllegalArgumentException.class, () -> s.create(new CreateRoomRequest("seed", bad))); }
 @Test void roomExpires() throws Exception {
  var s = new RoomService(Duration.ofMillis(1), 20);
  Room r = s.create(new CreateRoomRequest("seed", manifest()));
  Thread.sleep(5);
  assertThrows(NoSuchElementException.class, () -> s.get(r.roomId())); }
 @Test void roomFullRejected() { var s = new RoomService(2, 2);
  Room r = s.create(new CreateRoomRequest("seed", manifest()));
  s.join(r.roomId(), new JoinRoomRequest("p2"));
  assertThrows(IllegalStateException.class, () -> s.join(r.roomId(), new JoinRoomRequest("p3"))); }
 @Test void updateHaveFiltersInvalidIndexes() { var s = svc();
  Room r = s.create(new CreateRoomRequest("seed", manifest()));
  s.join(r.roomId(), new JoinRoomRequest("leecher"));
  s.updateHave(r.roomId(), "leecher", List.of(0, 99)); // longer than the manifest is rejected outright
  assertThrows(IllegalArgumentException.class, () -> s.updateHave(r.roomId(), "leecher", List.of(0, 0, 99, -1)));
  assertEquals(List.of(0), s.get(r.roomId()).peers().stream()
    .filter(p -> p.peerId().equals("leecher")).findFirst().orElseThrow().haveChunks()); }
 @Test void recreateWithSameCodeAfterRestart() { var s = svc();
  Room r = s.create(new CreateRoomRequest("seed", manifest(), "MYCODE1234"));
  assertEquals("MYCODE1234", r.roomId());
  // Taken code falls back to a fresh random code, never hijacks the room.
  Room r2 = s.create(new CreateRoomRequest("other", manifest(), "MYCODE1234"));
  assertNotEquals("MYCODE1234", r2.roomId()); }
 @Test void onlyTokenHolderOwnsPeer() { var s = svc();
  Room r = s.create(new CreateRoomRequest("seed", manifest(), null, "sender-secret-token"));
  assertTrue(s.authorized(r.roomId(), "seed", "sender-secret-token"));
  assertFalse(s.authorized(r.roomId(), "seed", "guess")); assertFalse(s.authorized(r.roomId(), "seed", null));
  assertFalse(s.authorized(r.roomId(), "ghost", null)); assertFalse(s.authorized("NOPE", "seed", null));
  assertThrows(SecurityException.class, () -> s.join(r.roomId(), new JoinRoomRequest("seed", "attacker-token-123")));
  s.join(r.roomId(), new JoinRoomRequest("seed", "sender-secret-token"));
  s.leave(r.roomId(), "seed"); assertFalse(s.authorized(r.roomId(), "seed", "sender-secret-token")); }
}
