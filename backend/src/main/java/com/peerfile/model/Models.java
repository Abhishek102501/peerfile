package com.peerfile.model;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.time.Instant; import java.util.*;
public final class Models {
 public record ChunkMeta(@Min(0) int index, @Min(1) @Max(1048576) long size,
   @Pattern(regexp="[0-9a-fA-F]{64}", message="sha256 must be 64 hex chars") String sha256) {}
 public record FileManifest(
   @NotBlank @Size(max=64) String fileId,
   @NotBlank @Size(max=255) String name,
   @Min(0) @Max(2147483648L) long size,
   @NotBlank @Size(max=128) String mimeType,
   @Min(1024) @Max(1048576) int chunkSize,
   @Pattern(regexp="[0-9a-fA-F]{64}", message="fileSha256 must be 64 hex chars") String fileSha256,
   @NotNull @Size(max=100000) List<@Valid ChunkMeta> chunks, Instant createdAt) {}
 public record CreateRoomRequest(@NotBlank @Size(max=64) String peerId, @NotNull @Valid FileManifest manifest, @Size(max=12) String roomId,
   @NotBlank @Size(min=16, max=128) String token) {
   public CreateRoomRequest(String peerId, FileManifest manifest) { this(peerId, manifest, null, null); }
   public CreateRoomRequest(String peerId, FileManifest manifest, String roomId) { this(peerId, manifest, roomId, null); } }
 public record JoinRoomRequest(@NotBlank @Size(max=64) String peerId, @NotBlank @Size(min=16, max=128) String token) {
   public JoinRoomRequest(String peerId) { this(peerId, null); } }
 public record Peer(String peerId, Instant joinedAt, List<Integer> haveChunks) {}
 public record Room(String roomId, FileManifest manifest, List<Peer> peers, Instant createdAt) {}
 public record ApiError(String error, String code, int status) {}
}
