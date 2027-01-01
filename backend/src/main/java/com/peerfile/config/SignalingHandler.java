package com.peerfile.config;
import com.fasterxml.jackson.databind.*;
import com.peerfile.service.RoomService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.*;
import org.springframework.web.socket.handler.TextWebSocketHandler;
import java.util.*; import java.util.concurrent.*;
/** Relays WebRTC offer/answer/ICE between peers in a room, plus a chunk-relay
 * fallback (relay-want/relay-chunk, base64) used only when the direct
 * DataChannel cannot open (strict NAT / STUN-only). P2P stays primary; relay
 * chunks are SHA-256-verified by the receiver exactly like P2P chunks, and
 * the tracker stores nothing.
 * Hardened: room must exist, sender must be registered under its claimed id,
 * recipient must be in the room, message type allow-list, size caps,
 * relay index/exact-chunk-size validation, per-peer relay rate limit,
 * peer-offline feedback instead of silent drop. */
@Component public class SignalingHandler extends TextWebSocketHandler {
 private final ObjectMapper mapper = new ObjectMapper();
 private final Map<String,WebSocketSession> sessions = new ConcurrentHashMap<>();
 // Messages for a peer whose socket has not registered yet (receiver offer
 // races sender's first poll). Queued briefly instead of dropped, delivered
 // on register. Without this the offer is lost forever and transfer sits 0%.
 private record Queued(String payload, long expiresAt) {}
 private final Map<String,Deque<Queued>> pending = new ConcurrentHashMap<>();
 private static final long PENDING_TTL_MS = 60_000; private static final int PENDING_CAP = 100;
 private final RoomService rooms;
 private static final Set<String> TYPES = Set.of("register","offer","answer","ice","relay-want","relay-chunk");
 // Signaling is tiny; relay-chunk carries one base64 chunk (256 KiB -> ~350 KB,
 // manifest chunkSize cap is 1 MiB -> ~1.4 MB). Cap covers the largest legal chunk.
 private static final int MAX_PAYLOAD = 1536 * 1024;
 private static final int MAX_SIGNALING_PAYLOAD = 64 * 1024;
 // Per-peer relay budget per rolling minute: enough for ~1.6 MB/s sustained
 // relay, far below abuse-as-CDN territory. Package-private ctor for tests.
 private final int maxRelayMsgsPerMin; private final long maxRelayBytesPerMin;
 private record RelayUse(long at, int bytes) {}
 private final Map<String,Deque<RelayUse>> relayUse = new ConcurrentHashMap<>();
 @Autowired public SignalingHandler(RoomService rooms) { this(rooms, 900, 96L * 1024 * 1024); }
 // A closed socket may just be a network blip; only a peer that stays away is
 // removed, so crashed/closed tabs stop counting towards the room limit.
 private static final long AWAY_GRACE_MS = 45_000;
 private final long awayGraceMs;
 private final ScheduledExecutorService reaper = Executors.newSingleThreadScheduledExecutor(r -> {
  Thread t = new Thread(r, "peer-reaper"); t.setDaemon(true); return t; });
 SignalingHandler(RoomService rooms, int maxRelayMsgsPerMin, long maxRelayBytesPerMin) { this(rooms, maxRelayMsgsPerMin, maxRelayBytesPerMin, AWAY_GRACE_MS); }
 SignalingHandler(RoomService rooms, int maxRelayMsgsPerMin, long maxRelayBytesPerMin, long awayGraceMs) {
  this.awayGraceMs = awayGraceMs;
  this.rooms = rooms; this.maxRelayMsgsPerMin = maxRelayMsgsPerMin; this.maxRelayBytesPerMin = maxRelayBytesPerMin;
 }

 public void afterConnectionEstablished(WebSocketSession s) throws Exception {
  s.setTextMessageSizeLimit(MAX_PAYLOAD);
  send(s, "{\"type\":\"connected\"}");
 }
 protected void handleTextMessage(WebSocketSession s, TextMessage msg) throws Exception {
  if (msg.getPayloadLength() > MAX_PAYLOAD) { error(s, "Signaling message too large"); return; }
  JsonNode n;
  try { n = mapper.readTree(msg.getPayload()); } catch (Exception e) { error(s, "Invalid JSON"); return; }
  String type = n.path("type").asText(), room = n.path("roomId").asText().toUpperCase(Locale.ROOT);
  String from = n.path("from").asText(), to = n.path("to").asText();
  if (!TYPES.contains(type) || room.isBlank() || from.isBlank() || from.length() > 64) { error(s, "Invalid signaling message"); return; }
  if (!rooms.exists(room)) { error(s, "Room not found or expired"); return; }
  if (!rooms.hasPeer(room, from)) { error(s, "Peer not in room — join the room first"); return; }
  if (type.equals("register")) {
   // Peer ids are visible to the whole room, so the id alone proves nothing.
   if (!rooms.authorized(room, from, n.path("token").asText(""))) { error(s, "Peer token rejected"); return; }
   String key = room + ":" + from;
   sessions.put(key, s); s.getAttributes().put("key", key);
   Deque<Queued> q = pending.remove(key);
   if (q != null) synchronized (s) {
    long now = System.currentTimeMillis();
    for (Queued m : q) if (m.expiresAt() > now) send(s, m.payload());
   }
   return;
  }
  // Sender must own the identity it claims.
  if (!Objects.equals(s.getAttributes().get("key"), room + ":" + from)) { error(s, "Not registered as this peer"); return; }
  if (to.isBlank() || to.equals(from)) { error(s, "Invalid recipient"); return; }
  if (!rooms.hasPeer(room, to)) { // "from" lets the client tell which of its links is dead
   send(s, mapper.createObjectNode().put("type", "error").put("message", "Recipient not in room").put("from", to).toString()); return; }
  boolean relay = type.startsWith("relay-");
  if (!relay && msg.getPayloadLength() > MAX_SIGNALING_PAYLOAD) { error(s, "Signaling message too large"); return; }
  if (relay && !validRelay(s, room, n, type)) return;
  if (relay && !relayBudgetOk(room + ":" + from, msg.getPayloadLength())) {
   error(s, "Relay rate limit exceeded — slow down or retry shortly"); return; }
  WebSocketSession target = sessions.get(room + ":" + to);
  if (target != null && send(target, msg.getPayload())) return;
  if (relay) {
   // Never queue relay chunks for an offline peer (size + staleness);
   // tell the sender immediately so it can fail/retry instead of hanging.
   send(s, "{\"type\":\"peer-offline\",\"from\":\"" + to + "\",\"to\":\"" + from + "\"}");
  } else {
   Deque<Queued> q = pending.computeIfAbsent(room + ":" + to, k -> new ConcurrentLinkedDeque<>());
   long now = System.currentTimeMillis();
   q.removeIf(m -> m.expiresAt() <= now);
   if (q.size() < PENDING_CAP) q.add(new Queued(msg.getPayload(), now + PENDING_TTL_MS));
   send(s, "{\"type\":\"peer-offline\",\"from\":\"" + to + "\",\"to\":\"" + from + "\"}");
  }
 }
 /** relay-want: index in range. relay-chunk: index in range and base64 data
  * decodes to EXACTLY the manifest size for that chunk (no oversize payloads). */
 private boolean validRelay(WebSocketSession s, String room, JsonNode n, String type) throws Exception {
  var manifest = rooms.get(room).manifest();
  JsonNode idx = n.path("index");
  if (!idx.isIntegralNumber() || idx.asInt() < 0 || idx.asInt() >= manifest.chunks().size()) {
   error(s, "Invalid relay chunk index"); return false; }
  if (type.equals("relay-chunk")) {
   String data = n.path("data").asText("");
   long chunkSize = manifest.chunks().get(idx.asInt()).size();
   if (data.length() > 4 * ((chunkSize + 2) / 3) + 4) { error(s, "Relay chunk too large"); return false; }
   try {
    if (Base64.getDecoder().decode(data).length != chunkSize) { error(s, "Relay chunk size mismatch"); return false; }
   } catch (IllegalArgumentException e) { error(s, "Relay chunk is not valid base64"); return false; }
  }
  return true;
 }
 private boolean relayBudgetOk(String key, int bytes) {
  long now = System.currentTimeMillis();
  Deque<RelayUse> q = relayUse.computeIfAbsent(key, k -> new ConcurrentLinkedDeque<>());
  synchronized (q) {
   q.removeIf(u -> now - u.at() > 60_000);
   long used = q.stream().mapToLong(RelayUse::bytes).sum();
   if (q.size() >= maxRelayMsgsPerMin || used + bytes > maxRelayBytesPerMin) return false;
   q.add(new RelayUse(now, bytes)); return true;
  }
 }
 /** All sends go through here: a session allows one writer at a time, and a
  * dead recipient must not throw into (and thereby close) the sender's session. */
 private static boolean send(WebSocketSession s, String payload) {
  synchronized (s) {
   if (!s.isOpen()) return false;
   try { s.sendMessage(new TextMessage(payload)); return true; }
   catch (java.io.IOException | IllegalStateException e) { return false; }
  }
 }
 private void error(WebSocketSession s, String m) {
  send(s, "{\"type\":\"error\",\"message\":\"" + m + "\"}");
 }
 public void afterConnectionClosed(WebSocketSession s, CloseStatus c) {
  Object k = s.getAttributes().get("key");
  if (k == null || !sessions.remove(k.toString(), s)) return; // only remove if still ours
  String key = k.toString(); relayUse.remove(key); int at = key.indexOf(':');
  java.time.Instant closed = java.time.Instant.now();
  reaper.schedule(() -> {
   if (sessions.containsKey(key)) return; // reconnected
   pending.remove(key); rooms.leaveIfJoinedBefore(key.substring(0, at), key.substring(at + 1), closed);
  }, awayGraceMs, TimeUnit.MILLISECONDS);
 }
}
