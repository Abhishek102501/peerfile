package com.peerfile.service;
import com.peerfile.model.Models.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.*;
import java.util.*; import java.util.concurrent.*;
@Service public class RoomService {
 private final Map<String,Room> rooms = new ConcurrentHashMap<>();
 // roomId -> peerId -> secret. Kept out of Room so it is never serialized:
 // peer ids are public to everyone holding the room code, tokens are not.
 private final Map<String,Map<String,String>> tokens = new ConcurrentHashMap<>();
 private final Duration ttl; private final int maxPeers;
 private static final char[] ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789".toCharArray(); // no look-alikes
 private final SecureRandom random = new SecureRandom();
 @org.springframework.beans.factory.annotation.Autowired
 public RoomService(@Value("${peerfile.room-ttl-hours:2}") long ttlHours,
                    @Value("${peerfile.max-peers-per-room:20}") int maxPeers) {
  this.ttl = Duration.ofHours(ttlHours); this.maxPeers = maxPeers;
 }
 public RoomService(Duration ttl, int maxPeers) { this.ttl = ttl; this.maxPeers = maxPeers; } // tests

 public Room create(CreateRoomRequest r) {
  validateManifest(r.manifest()); purgeExpired();
  // Sender may request its previous code after a tracker restart wiped
  // in-memory rooms; honor it only if valid and currently free.
  String want = r.roomId() == null ? null : r.roomId().toUpperCase(Locale.ROOT);
  String id;
  if (want != null && want.matches("[A-Z0-9]{6,12}") && !rooms.containsKey(want)) id = want;
  else do { id = newCode(); } while (rooms.containsKey(id));
  Room room = new Room(id, r.manifest(),
    new CopyOnWriteArrayList<>(List.of(new Peer(r.peerId(), Instant.now(), allChunks(r.manifest())))), Instant.now());
  rooms.put(id, room); remember(id, r.peerId(), r.token()); return room;
 }
 public Room join(String id, JoinRoomRequest r) {
  Room room = get(id);
  synchronized (room) {
   var existing = room.peers().stream().filter(p -> p.peerId().equals(r.peerId())).findFirst();
   if (existing.isPresent() && !authorized(room.roomId(), r.peerId(), r.token())) throw new SecurityException("Peer id already in use");
   if (existing.isEmpty() && room.peers().size() >= maxPeers) throw new IllegalStateException("Room is full");
   room.peers().removeIf(p -> p.peerId().equals(r.peerId()));
   // Re-join must NOT wipe a seeder's haveChunks (sender testing own room / reconnect).
   room.peers().add(new Peer(r.peerId(), existing.map(Peer::joinedAt).orElse(Instant.now()),
     existing.map(Peer::haveChunks).orElse(List.of())));
   remember(room.roomId(), r.peerId(), r.token());
  }
  return room;
 }
 public Room get(String id) {
  if (id == null) throw new NoSuchElementException("Room not found");
  Room r = rooms.get(id.toUpperCase(Locale.ROOT));
  if (r == null || expired(r)) { if (r != null) { rooms.remove(r.roomId()); tokens.remove(r.roomId()); } throw new NoSuchElementException("Room not found or expired: " + id); }
  return r;
 }
 private void remember(String roomId, String peerId, String token) {
  tokens.computeIfAbsent(roomId, k -> new ConcurrentHashMap<>()).put(peerId, token == null ? "" : token); }
 /** True only if token is the secret this peer created/joined the room with. */
 public boolean authorized(String id, String peerId, String token) {
  var peers = id == null || peerId == null ? null : tokens.get(id.toUpperCase(Locale.ROOT));
  String known = peers == null ? null : peers.get(peerId);
  return known != null && MessageDigest.isEqual(known.getBytes(StandardCharsets.UTF_8),
    (token == null ? "" : token).getBytes(StandardCharsets.UTF_8)); }
 public boolean hasPeer(String id, String peerId) {
  try { return get(id).peers().stream().anyMatch(p -> p.peerId().equals(peerId)); }
  catch (NoSuchElementException e) { return false; } }
 public boolean exists(String id) { try { get(id); return true; } catch (NoSuchElementException e) { return false; } }
 public void updateHave(String id, String peerId, List<Integer> have) {
  Room room = get(id);
  if (have == null || have.size() > room.manifest().chunks().size()) throw new IllegalArgumentException("Invalid have-chunk list");
  var valid = have.stream().filter(i -> i != null && i >= 0 && i < room.manifest().chunks().size()).distinct().toList();
  room.peers().replaceAll(p -> p.peerId().equals(peerId) ? new Peer(peerId, p.joinedAt(), valid) : p);
 }
 public void leave(String id, String peerId) {
  Room r = rooms.get(id.toUpperCase(Locale.ROOT));
  if (r == null) return;
  synchronized (r) {
   r.peers().removeIf(p -> p.peerId().equals(peerId));
   var t = tokens.get(r.roomId()); if (t != null) t.remove(peerId);
  }
 }
 /** Removes a peer whose socket is gone, unless it has joined again since. */
 public void leaveIfJoinedBefore(String id, String peerId, Instant when) {
  Room r = rooms.get(id.toUpperCase(Locale.ROOT));
  if (r != null && r.peers().stream().anyMatch(p -> p.peerId().equals(peerId) && p.joinedAt().isBefore(when))) leave(id, peerId);
 }
 public int roomCount() { purgeExpired(); return rooms.size(); }
 private boolean expired(Room r) { return Instant.now().isAfter(r.createdAt().plus(ttl)); }
 private void purgeExpired() { rooms.values().removeIf(r -> { if (!expired(r)) return false; tokens.remove(r.roomId()); return true; }); }
 private String newCode() { // 10 chars from 31-symbol alphabet ≈ 49 bits — guessing is infeasible with rate limiting
  var sb = new StringBuilder(10);
  for (int i = 0; i < 10; i++) sb.append(ALPHABET[random.nextInt(ALPHABET.length)]);
  return sb.toString();
 }
 static void validateManifest(FileManifest m) {
  long sum = 0;
  for (int i = 0; i < m.chunks().size(); i++) {
   var c = m.chunks().get(i);
   if (c.index() != i) throw new IllegalArgumentException("Chunk indexes must be sequential from 0");
   if (c.size() > m.chunkSize()) throw new IllegalArgumentException("Chunk larger than chunkSize");
   sum += c.size();
  }
  if (sum != m.size()) throw new IllegalArgumentException("Chunk sizes do not sum to file size");
  long expected = m.size() == 0 ? 0 : (m.size() + m.chunkSize() - 1) / m.chunkSize();
  if (expected != m.chunks().size()) throw new IllegalArgumentException("Chunk count does not match size/chunkSize");
 }
 private List<Integer> allChunks(FileManifest m) { return m.chunks().stream().map(ChunkMeta::index).toList(); }
 public static List<Integer> rarestFirst(Collection<Integer> missing, Map<Integer,Integer> availability) {
  return missing.stream().sorted(Comparator.comparingInt((Integer i) -> availability.getOrDefault(i, 0)).thenComparingInt(i -> i)).toList();
 }
}
