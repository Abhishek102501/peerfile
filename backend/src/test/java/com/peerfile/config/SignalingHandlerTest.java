package com.peerfile.config;
import com.peerfile.config.SignalingHandler;
import com.peerfile.model.Models.*;
import com.peerfile.service.RoomService;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.web.socket.*;
import java.time.Instant; import java.util.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
class SignalingHandlerTest {
 static final String H = "a".repeat(64);
 RoomService rooms; SignalingHandler handler; String roomId;
 SignalingHandlerTest() {
  rooms = new RoomService(2, 20);
  var m = new FileManifest("f1","a.bin",262144,"application/octet-stream",262144,H,
    List.of(new ChunkMeta(0,262144,H)), Instant.now());
  roomId = rooms.create(new CreateRoomRequest("seed", m)).roomId();
  rooms.join(roomId, new JoinRoomRequest("leecher"));
  handler = new SignalingHandler(rooms);
 }
 WebSocketSession session() {
  var s = mock(WebSocketSession.class);
  when(s.getAttributes()).thenReturn(new HashMap<>());
  when(s.isOpen()).thenReturn(true);
  return s;
 }
 String msg(String type, String from, String to) {
  return "{\"type\":\"" + type + "\",\"roomId\":\"" + roomId + "\",\"from\":\"" + from
    + "\",\"to\":\"" + to + "\",\"payload\":{\"type\":\"offer\",\"sdp\":\"x\"}}";
 }
 @Test void offerBeforeSenderRegistersIsQueuedAndDeliveredOnRegister() throws Exception {
  var leecher = session(); var seed = session();
  handler.handleTextMessage(leecher, new TextMessage(msg("register","leecher","seed")));
  // Receiver offer races sender registration: must be queued, not dropped.
  handler.handleTextMessage(leecher, new TextMessage(msg("offer","leecher","seed")));
  verify(seed, never()).sendMessage(any());
  handler.handleTextMessage(seed, new TextMessage(msg("register","seed","leecher")));
  var cap = ArgumentCaptor.forClass(TextMessage.class);
  verify(seed, atLeastOnce()).sendMessage(cap.capture());
  assertTrue(cap.getAllValues().stream().anyMatch(m -> m.getPayload().contains("\"offer\"")),
    "queued offer delivered to sender on register");
 }
 @Test void unjoinedPeerCannotRegister() throws Exception {
  var ghost = session();
  handler.handleTextMessage(ghost, new TextMessage(msg("register","ghost","seed")));
  var cap = ArgumentCaptor.forClass(TextMessage.class);
  verify(ghost).sendMessage(cap.capture());
  assertTrue(cap.getValue().getPayload().contains("Peer not in room"));
 }
}
