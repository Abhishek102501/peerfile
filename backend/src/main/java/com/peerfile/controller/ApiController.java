package com.peerfile.controller;
import com.peerfile.model.Models.*; import com.peerfile.service.RoomService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.*;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.*;
import java.util.*; import java.util.concurrent.*;
@RestController @RequestMapping("/api")
public class ApiController {
 private final RoomService rooms;
 // Simple per-IP token bucket for create/join (room-code guessing defence).
 private final Map<String,long[]> buckets = new ConcurrentHashMap<>(); // ip -> [windowStartMs, count]
 @Value("${peerfile.rate-limit-per-minute:30}") int rateLimit;
 // Header carrying the real client IP, set by a proxy we trust. Behind Render
 // every request otherwise shares the proxy's address and one rate limit.
 // Render fronts services with Cloudflare, so CF-Connecting-IP is the default
 // there (X-Forwarded-For is appended to, hence spoofable). Elsewhere: off.
 @Value("${peerfile.client-ip-header:}") String clientIpHeader = "";
 private static final boolean ON_RENDER = System.getenv("RENDER") != null;
 public ApiController(RoomService r) { rooms = r; }

 @GetMapping("/health") Map<String,Object> health() {
  return Map.of("status","ok","rooms",rooms.roomCount(),"service","peerfile-tracker","relay",true,"version","relay-3");
 }
 @PostMapping("/rooms") ResponseEntity<?> create(@Valid @RequestBody CreateRoomRequest r, HttpServletRequest req) {
  if (!allow(req)) return tooMany();
  return ResponseEntity.status(201).body(rooms.create(r));
 }
 @GetMapping("/rooms/{id}") Room get(@PathVariable String id) { return rooms.get(id); }
 /** Peer ids only: what a seeder polls for, without the whole manifest. */
 @GetMapping("/rooms/{id}/peers") List<String> peers(@PathVariable String id) {
  return rooms.get(id).peers().stream().map(Peer::peerId).toList();
 }
 @PostMapping("/rooms/{id}/join") ResponseEntity<?> join(@PathVariable String id, @Valid @RequestBody JoinRoomRequest r, HttpServletRequest req) {
  if (!allow(req)) return tooMany();
  return ResponseEntity.ok(rooms.join(id, r));
 }
 @PutMapping("/rooms/{id}/peers/{peerId}/have") ResponseEntity<Void> have(@PathVariable String id, @PathVariable String peerId,
   @RequestHeader(value = "X-Peer-Token", required = false) String token, @RequestBody List<Integer> have) {
  requireOwner(id, peerId, token);
  rooms.updateHave(id, peerId, have); return ResponseEntity.noContent().build(); // never echo the manifest
 }
 @DeleteMapping("/rooms/{id}/peers/{peerId}") ResponseEntity<Void> leave(@PathVariable String id, @PathVariable String peerId,
   @RequestHeader(value = "X-Peer-Token", required = false) String token) {
  requireOwner(id, peerId, token);
  rooms.leave(id, peerId); return ResponseEntity.noContent().build();
 }
 private void requireOwner(String id, String peerId, String token) {
  rooms.get(id); // 404 for unknown rooms
  if (!rooms.authorized(id, peerId, token)) throw new SecurityException("Not allowed to change this peer");
 }
 private String clientIp(HttpServletRequest req) {
  String name = !clientIpHeader.isBlank() ? clientIpHeader : ON_RENDER ? "CF-Connecting-IP" : null;
  String ip = name == null ? null : req.getHeader(name);
  return ip == null || ip.isBlank() || ip.length() > 64 ? req.getRemoteAddr() : ip.trim();
 }
 private boolean allow(HttpServletRequest req) {
  String ip = clientIp(req); long now = System.currentTimeMillis();
  var b = buckets.compute(ip, (k, v) -> (v == null || now - v[0] > 60000) ? new long[]{now, 1} : new long[]{v[0], v[1] + 1});
  if (buckets.size() > 10000) buckets.entrySet().removeIf(e -> now - e.getValue()[0] > 60000);
  return b[1] <= rateLimit;
 }
 private ResponseEntity<ApiError> tooMany() {
  return ResponseEntity.status(429).body(new ApiError("Too many requests — wait a minute and retry.", "RATE_LIMITED", 429));
 }
 @ExceptionHandler(NoSuchElementException.class)
 ResponseEntity<ApiError> nf(NoSuchElementException e) { return ResponseEntity.status(404).body(new ApiError(e.getMessage(), "ROOM_NOT_FOUND", 404)); }
 @ExceptionHandler(SecurityException.class)
 ResponseEntity<ApiError> forbidden(SecurityException e) { return ResponseEntity.status(403).body(new ApiError(e.getMessage(), "FORBIDDEN", 403)); }
 @ExceptionHandler(IllegalArgumentException.class)
 ResponseEntity<ApiError> bad(IllegalArgumentException e) { return ResponseEntity.status(400).body(new ApiError(e.getMessage(), "VALIDATION", 400)); }
 @ExceptionHandler(IllegalStateException.class)
 ResponseEntity<ApiError> conflict(IllegalStateException e) { return ResponseEntity.status(409).body(new ApiError(e.getMessage(), "CONFLICT", 409)); }
 @ExceptionHandler(MethodArgumentNotValidException.class)
 ResponseEntity<ApiError> invalid(MethodArgumentNotValidException e) {
  String msg = e.getBindingResult().getFieldErrors().stream().findFirst()
    .map(f -> f.getField() + ": " + f.getDefaultMessage()).orElse("Invalid request");
  return ResponseEntity.status(400).body(new ApiError(msg, "VALIDATION", 400));
 }
}
