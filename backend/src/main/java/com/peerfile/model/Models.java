package com.peerfile.model;
import jakarta.validation.constraints.*;
import java.time.Instant; import java.util.*;
public final class Models {
 public record ChunkMeta(@Min(0) int index,@Min(1) long size,@NotBlank String sha256){}
 public record FileManifest(@NotBlank String fileId,@NotBlank String name,@Min(0) long size,@NotBlank String mimeType,
   @Min(1024) int chunkSize,@NotBlank String fileSha256,@NotEmpty List<ChunkMeta> chunks,Instant createdAt){}
 public record CreateRoomRequest(@NotBlank String peerId,@NotNull FileManifest manifest){}
 public record JoinRoomRequest(@NotBlank String peerId){}
 public record Peer(@NotBlank String peerId,Instant joinedAt,List<Integer> haveChunks){}
 public record Room(String roomId,FileManifest manifest,List<Peer> peers,Instant createdAt){}
 public record Signal(@NotBlank String type,@NotBlank String from,@NotBlank String to,Object payload){}
}
