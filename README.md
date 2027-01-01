# PeerFile — P2P File Distribution System

Mini-BitTorrent for the browser: a Java/Spring Boot tracker introduces peers, then file bytes flow **directly peer-to-peer** over WebRTC DataChannels in 256 KB chunks, each verified with SHA-256.

## Architecture
```
Seeder browser ──(1) POST /api/rooms: manifest──▶ Spring Boot Tracker
Leecher browser ─(2) POST /api/rooms/{id}/join─▶  (rooms, peer registry,
        │                                            chunk manifests, health)
        └──────(3) WebSocket /ws/signaling: offer/answer/ICE relay ──┘
Seeder ◀═══════(4) WebRTC DataChannel: 256KB chunks, rarest-first ═══▶ Leecher
                     per-chunk SHA-256 verify → bitmap resume → file SHA-256
```
The tracker never sees file bytes — it stores only metadata (name, size, chunk hashes) and relays signaling.

## Features
- 256 KB chunking with per-chunk + whole-file SHA-256 verification (corrupt chunk → automatic re-request)
- Rarest-first chunk scheduling (fewest holders first), unit-tested both sides
- Resume: received-chunk bitmap persisted in localStorage; rejoining skips completed chunks
- Backpressure-aware sending (pauses above 4 MB DataChannel buffer)
- Room codes, peer registry with have-chunk announcements, health endpoint

## Run
```bash
docker compose up --build        # tracker :8080, frontend :5173
# or manually:
cd backend && mvn spring-boot:run
cd frontend && npm install && npm run dev
```
Open two browser windows: share a file in one, enter the room code in the other.

## Tests
```bash
cd frontend && npm test          # chunking, rarest-first, bitmap resume, availability
cd backend && mvn test           # room create/join, rarest-first, unknown room
```

## Resume bullets
- Built PeerFile, a BitTorrent-style P2P file distribution system: Spring Boot tracker/signaling server (WebSocket rooms, peer registry, chunk-manifest API) with a React client transferring files peer-to-peer over WebRTC DataChannels.
- Implemented 256 KB chunking with per-chunk and whole-file SHA-256 integrity verification, rarest-first scheduling, bitmap-based resumable downloads, and DataChannel backpressure handling; covered scheduling/chunking logic with unit tests.

## Honest limitations
- Single seeder connection per leecher in the UI today; multi-peer rarest-first logic is implemented/tested in the scheduler and tracker API, but parallel multi-source download in the client is the next step.
- STUN only — peers behind strict NATs need a TURN server.
- Tracker state is in-memory (rooms lost on restart); production would use Redis/Postgres + auth + rate limiting.
- Resume bitmap persists, but chunk bytes are kept in memory — a page reload restarts byte transfer for missing chunks only if the seeder is still present.
