package com.peerfile.config;
import com.fasterxml.jackson.databind.*;
import com.peerfile.service.RoomService;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.*;
import org.springframework.web.socket.handler.TextWebSocketHandler;
import java.util.*; import java.util.concurrent.*;
/** Relays WebRTC offer/answer/ICE between peers in a room. File bytes never pass here.
 * Hardened: room must exist, sender must be registered under its claimed id,
 * message type allow-list, size cap, peer-offline feedback instead of silent drop. */
@Component public class SignalingHandler extends TextWebSocketHandler {
 private final ObjectMapper mapper = new ObjectMapper();
 private final Map<String,WebSocketSession> sessions = new ConcurrentHashMap<>();
 private final RoomService rooms;
 private static final Set<String> TYPES = Set.of("register","offer","answer","ice");
 private static final int MAX_PAYLOAD = 64 * 1024;
 public SignalingHandler(RoomService rooms) { this.rooms = rooms; }

 public void afterConnectionEstablished(WebSocketSession s) throws Exception {
  s.setTextMessageSizeLimit(MAX_PAYLOAD);
  s.sendMessage(new TextMessage("{\"type\":\"connected\"}"));
 }
 protected void handleTextMessage(WebSocketSession s, TextMessage msg) throws Exception {
  if (msg.getPayloadLength() > MAX_PAYLOAD) { error(s, "Signaling message too large"); return; }
  JsonNode n;
  try { n = mapper.readTree(msg.getPayload()); } catch (Exception e) { error(s, "Invalid JSON"); return; }
  String type = n.path("type").asText(), room = n.path("roomId").asText().toUpperCase(Locale.ROOT);
  String from = n.path("from").asText(), to = n.path("to").asText();
  if (!TYPES.contains(type) || room.isBlank() || from.isBlank() || from.length() > 64) { error(s, "Invalid signaling message"); return; }
  if (!rooms.exists(room)) { error(s, "Room not found or expired"); return; }
  if (type.equals("register")) {
   sessions.put(room + ":" + from, s); s.getAttributes().put("key", room + ":" + from); return;
  }
  // Sender must own the identity it claims.
  if (!Objects.equals(s.getAttributes().get("key"), room + ":" + from)) { error(s, "Not registered as this peer"); return; }
  if (to.isBlank() || to.equals(from)) { error(s, "Invalid recipient"); return; }
  WebSocketSession target = sessions.get(room + ":" + to);
  if (target != null && target.isOpen()) {
   synchronized (target) { target.sendMessage(new TextMessage(msg.getPayload())); }
  } else {
   s.sendMessage(new TextMessage("{\"type\":\"peer-offline\"}"));
  }
 }
 private void error(WebSocketSession s, String m) throws Exception {
  s.sendMessage(new TextMessage("{\"type\":\"error\",\"message\":\"" + m + "\"}"));
 }
 public void afterConnectionClosed(WebSocketSession s, CloseStatus c) {
  Object k = s.getAttributes().get("key");
  if (k != null) sessions.remove(k.toString(), s); // only remove if still ours
 }
}
