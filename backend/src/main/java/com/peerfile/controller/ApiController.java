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
 public ApiController(RoomService r) { rooms = r; }

 @GetMapping("/health") Map<String,Object> health() {
  return Map.of("status","ok","rooms",rooms.roomCount(),"service","peerfile-tracker","relay",true,"version","relay-2");
 }
 @PostMapping("/rooms") ResponseEntity<?> create(@Valid @RequestBody CreateRoomRequest r, HttpServletRequest req) {
  if (!allow(req)) return tooMany();
  return ResponseEntity.status(201).body(rooms.create(r));
 }
 @GetMapping("/rooms/{id}") Room get(@PathVariable String id) { return rooms.get(id); }
 @PostMapping("/rooms/{id}/join") ResponseEntity<?> join(@PathVariable String id, @Valid @RequestBody JoinRoomRequest r, HttpServletRequest req) {
  if (!allow(req)) return tooMany();
  return ResponseEntity.ok(rooms.join(id, r));
 }
 @PutMapping("/rooms/{id}/peers/{peerId}/have") Room have(@PathVariable String id, @PathVariable String peerId, @RequestBody List<Integer> have) {
  rooms.updateHave(id, peerId, have); return rooms.get(id);
 }
 @DeleteMapping("/rooms/{id}/peers/{peerId}") ResponseEntity<Void> leave(@PathVariable String id, @PathVariable String peerId) {
  rooms.leave(id, peerId); return ResponseEntity.noContent().build();
 }
 private boolean allow(HttpServletRequest req) {
  String ip = req.getRemoteAddr(); long now = System.currentTimeMillis();
  var b = buckets.compute(ip, (k, v) -> (v == null || now - v[0] > 60000) ? new long[]{now, 1} : new long[]{v[0], v[1] + 1});
  if (buckets.size() > 10000) buckets.entrySet().removeIf(e -> now - e.getValue()[0] > 60000);
  return b[1] <= rateLimit;
 }
 private ResponseEntity<ApiError> tooMany() {
  return ResponseEntity.status(429).body(new ApiError("Too many requests — wait a minute and retry.", "RATE_LIMITED", 429));
 }
 @ExceptionHandler(NoSuchElementException.class)
 ResponseEntity<ApiError> nf(NoSuchElementException e) { return ResponseEntity.status(404).body(new ApiError(e.getMessage(), "ROOM_NOT_FOUND", 404)); }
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
