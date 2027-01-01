package com.peerfile.controller;
import com.peerfile.model.Models.*; import com.peerfile.service.RoomService;
import jakarta.validation.Valid; import org.springframework.http.*; import org.springframework.web.bind.annotation.*;
import java.util.*;
@RestController @RequestMapping("/api") @CrossOrigin(origins="*")
public class ApiController {
 private final RoomService rooms; public ApiController(RoomService r){rooms=r;}
 @GetMapping("/health") Map<String,Object> health(){return Map.of("status","ok","rooms",rooms.roomCount(),"service","peerfile-tracker");}
 @PostMapping("/rooms") ResponseEntity<Room> create(@Valid @RequestBody CreateRoomRequest r){return ResponseEntity.status(201).body(rooms.create(r));}
 @GetMapping("/rooms/{id}") Room get(@PathVariable String id){return rooms.get(id);}
 @PostMapping("/rooms/{id}/join") Room join(@PathVariable String id,@Valid @RequestBody JoinRoomRequest r){return rooms.join(id,r);}
 @PutMapping("/rooms/{id}/peers/{peerId}/have") Room have(@PathVariable String id,@PathVariable String peerId,@RequestBody List<Integer> have){rooms.updateHave(id,peerId,have);return rooms.get(id);}
 @DeleteMapping("/rooms/{id}/peers/{peerId}") void leave(@PathVariable String id,@PathVariable String peerId){rooms.leave(id,peerId);}
 @ExceptionHandler(NoSuchElementException.class) ResponseEntity<Map<String,String>> nf(NoSuchElementException e){return ResponseEntity.status(404).body(Map.of("error",e.getMessage()));}
}
