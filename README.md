# PeerFile — P2P File Distribution System

Mini-BitTorrent for the browser: a Java/Spring Boot tracker introduces peers, then file bytes flow
**directly peer-to-peer** over WebRTC DataChannels in 256 KB chunks (16 KiB wire frames), each
verified with SHA-256. Live: https://peerfile.vercel.app/ · Audit: [AUDIT.md](AUDIT.md)

## Architecture
```
Seeder browser ──(1) POST /api/rooms: manifest──▶ Spring Boot Tracker
Leecher browser ─(2) POST /api/rooms/{id}/join─▶  (rooms w/ TTL, peer registry,
        │                                            chunk manifests, rate limiting)
        └──────(3) WebSocket /ws/signaling: offer/answer/ICE relay ──┘
Seeder ◀═══════(4) WebRTC DataChannel: chunks, rarest-first, multi-peer ═══▶ Leecher
              per-chunk SHA-256 → IndexedDB resume → whole-file SHA-256
```
Direct P2P is primary: normally the tracker sees only metadata + signaling. If the DataChannel cannot open within ~8s (strict NAT, STUN-only), PeerFile falls back to **relay mode**: chunks travel base64 over the tracker WebSocket (validated room/peer/index/exact chunk size, rate-limited, nothing stored), still rarest-first and SHA-256-verified per chunk and whole-file. UI/log label relay mode clearly.

## Features
- 256 KB chunking, 16 KiB DataChannel framing, per-chunk + whole-file SHA-256 (corrupt → re-request)
- Swarm transfers: receivers trade chunks with each other while downloading and keep sharing afterwards
  (stop button, or close the tab); rarest-first with random tie-breaks, least-busy peer first
- Genuine resume: chunk bytes in IndexedDB + bitmap; refresh/rejoin skips completed chunks; bytes are deleted
  once the file is complete, or after 24h if abandoned
- Pause / resume / cancel, speed + ETA, connection status, watchdog re-request of stuck chunks
- Drag-and-drop, multi-file sharing, QR code + shareable `?room=` link, copy code/link, history
- Security: 10-char SecureRandom room codes, 2h room expiry, per-IP rate limiting, CORS/WS
  origin allow-list, signaling identity checks, structured API errors, manifest validation
- TURN-ready via env (STUN default); automatic tracker-relay fallback if direct WebRTC times out; backpressure-aware sending

## Run
```bash
docker compose up --build        # tracker :8080, frontend :5173
# or manually:
cd backend && mvn spring-boot:run
cd frontend && npm install && npm run dev
```
Open two browser windows: share a file in one, enter the room code (or open the QR/link) in the other.

## Environment variables
See [.env.example](.env.example). Frontend: `VITE_API_URL`, `VITE_WS_URL`, optional
`VITE_STUN_URL`, `VITE_TURN_URL`, `VITE_TURN_USERNAME`, `VITE_TURN_CREDENTIAL` (short-lived only).
Backend: `PEERFILE_ALLOWED_ORIGINS`, `PEERFILE_ROOM_TTL_HOURS`, `PEERFILE_MAX_PEERS`, `PEERFILE_RATE_LIMIT`.
Deploy: frontend on Vercel (root `frontend`), backend Docker on Render (root `backend`, health `/api/health`).

## Tests
```bash
cd frontend && npm test   # chunking, scheduling, resume, signaling, relay, link negotiation
cd backend && mvn test    # rooms, expiry, validation, rarest-first (needs Java 21 + Maven)
```

## Resume bullets
- Built PeerFile, a BitTorrent-style P2P file distribution system: Spring Boot tracker/signaling
  server (WebSocket rooms with TTL + rate limiting, peer registry, validated chunk-manifest API)
  with a React client transferring files peer-to-peer over WebRTC DataChannels.
- Implemented 256 KB chunking with 16 KiB wire framing, per-chunk and whole-file SHA-256
  verification, multi-peer rarest-first scheduling, IndexedDB-backed resumable downloads,
  pause/resume/cancel, and DataChannel backpressure; audited and hardened signaling/CORS.

## Honest limitations
- Tracker state in-memory (rooms lost on restart; short-lived by design — Redis if scaling out).
- Room code is the access capability (no accounts); codes expire in 2h.
- Final file assembly in memory — very large files may strain mobile browsers (OPFS is next).
- Strict NATs use the tracker relay fallback (slower, rate-limited ~96 MB/min/peer) unless a TURN server is configured via env. Sender tab must stay open until at least one
  receiver has the whole file.
