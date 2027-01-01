package com.peerfile.config; // same package: handleTextMessage is protected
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
 // ---- Relay fallback (WebRTC timeout -> tracker relay) ----
 String relay(String type, String from, String to, String extra) {
  return "{\"type\":\"" + type + "\",\"roomId\":\"" + roomId + "\",\"from\":\"" + from
    + "\",\"to\":\"" + to + "\"" + extra + "}";
 }
 WebSocketSession registered(String peer) throws Exception {
  var s = session();
  handler.handleTextMessage(s, new TextMessage(msg("register", peer, "x")));
  clearInvocations(s); return s;
 }
 @Test void relayWantAndChunkForwardedBetweenRoomPeers() throws Exception {
  var seed = registered("seed"); var leecher = registered("leecher");
  handler.handleTextMessage(leecher, new TextMessage(relay("relay-want","leecher","seed",",\"index\":0")));
  var cap = ArgumentCaptor.forClass(TextMessage.class);
  verify(seed).sendMessage(cap.capture());
  assertTrue(cap.getValue().getPayload().contains("relay-want"));
  String data = Base64.getEncoder().encodeToString(new byte[262144]);
  handler.handleTextMessage(seed, new TextMessage(relay("relay-chunk","seed","leecher",
    ",\"index\":0,\"data\":\"" + data + "\"")));
  verify(leecher).sendMessage(cap.capture());
  assertTrue(cap.getValue().getPayload().contains("relay-chunk"));
 }
 @Test void relayRejectsBadIndexWrongSizeAndOutsiderRecipient() throws Exception {
  var seed = registered("seed"); var leecher = registered("leecher");
  handler.handleTextMessage(leecher, new TextMessage(relay("relay-want","leecher","seed",",\"index\":9")));
  handler.handleTextMessage(seed, new TextMessage(relay("relay-chunk","seed","leecher",
    ",\"index\":0,\"data\":\"" + Base64.getEncoder().encodeToString(new byte[10]) + "\"")));
  handler.handleTextMessage(leecher, new TextMessage(relay("relay-want","leecher","ghost",",\"index\":0")));
  var cap = ArgumentCaptor.forClass(TextMessage.class);
  verify(leecher, atLeast(2)).sendMessage(cap.capture());
  assertTrue(cap.getAllValues().stream().anyMatch(m -> m.getPayload().contains("Invalid relay chunk index")));
  assertTrue(cap.getAllValues().stream().anyMatch(m -> m.getPayload().contains("Recipient not in room")));
  var cap2 = ArgumentCaptor.forClass(TextMessage.class);
  verify(seed, atLeastOnce()).sendMessage(cap2.capture());
  assertTrue(cap2.getAllValues().stream().anyMatch(m -> m.getPayload().contains("size mismatch")));
 }
 @Test void relayRateLimitEnforced() throws Exception {
  var limited = new SignalingHandler(rooms, 2, 10_000_000);
  var seed = session(); var leecher = session();
  limited.handleTextMessage(seed, new TextMessage(msg("register","seed","x")));
  limited.handleTextMessage(leecher, new TextMessage(msg("register","leecher","x")));
  clearInvocations(seed, leecher);
  for (int i = 0; i < 3; i++)
   limited.handleTextMessage(leecher, new TextMessage(relay("relay-want","leecher","seed",",\"index\":0")));
  var cap = ArgumentCaptor.forClass(TextMessage.class);
  verify(leecher).sendMessage(cap.capture());
  assertTrue(cap.getValue().getPayload().contains("rate limit"));
  verify(seed, times(2)).sendMessage(any()); // only first two forwarded
 }
 @Test void relayToOfflinePeerNotQueued() throws Exception {
  var leecher = registered("leecher"); // seed never registers
  handler.handleTextMessage(leecher, new TextMessage(relay("relay-want","leecher","seed",",\"index\":0")));
  var cap = ArgumentCaptor.forClass(TextMessage.class);
  verify(leecher).sendMessage(cap.capture());
  assertTrue(cap.getValue().getPayload().contains("peer-offline"));
 }
 @Test void registerWithWrongTokenCannotHijackPeer() throws Exception {
  rooms.join(roomId, new JoinRoomRequest("victim", "victim-secret-token"));
  var thief = session(); var victim = session();
  handler.handleTextMessage(thief, new TextMessage(relay("register","victim","x",",\"token\":\"wrong\"")));
  var cap = ArgumentCaptor.forClass(TextMessage.class);
  verify(thief).sendMessage(cap.capture());
  assertTrue(cap.getValue().getPayload().contains("token rejected"));
  handler.handleTextMessage(victim, new TextMessage(relay("register","victim","x",",\"token\":\"victim-secret-token\"")));
  verify(victim, never()).sendMessage(any());
 }
 @Test void deadRecipientIsReportedOfflineAndDoesNotBreakSender() throws Exception {
  var seed = registered("seed"); var leecher = registered("leecher");
  doThrow(new java.io.IOException("gone")).when(seed).sendMessage(any());
  handler.handleTextMessage(leecher, new TextMessage(relay("relay-want","leecher","seed",",\"index\":0")));
  var cap = ArgumentCaptor.forClass(TextMessage.class);
  verify(leecher).sendMessage(cap.capture());
  assertTrue(cap.getValue().getPayload().contains("peer-offline"));
 }
 @Test void awayPeerIsRemovedAfterGraceButReconnectedOneStays() throws Exception {
  handler = new SignalingHandler(rooms, 900, 1_000_000, 100);
  var seed = registered("seed"); var leecher = registered("leecher");
  handler.afterConnectionClosed(seed, null); handler.afterConnectionClosed(leecher, null);
  registered("seed"); // back within the grace period
  assertTrue(rooms.hasPeer(roomId, "leecher"));
  Thread.sleep(400);
  assertFalse(rooms.hasPeer(roomId, "leecher")); assertTrue(rooms.hasPeer(roomId, "seed"));
 }
}
