<div align="center">

![PeerFile banner](docs/banner.png)

# PeerFile — P2P File Distribution System

**Mini-BitTorrent for the browser.** A Spring Boot tracker introduces peers, then file bytes
flow **directly peer-to-peer** over WebRTC DataChannels in 256 KB chunks — every chunk
SHA-256 verified, rarest-first, swarm-style. No server stores your file.

[![Live Demo](https://img.shields.io/badge/Live-peerfile.vercel.app-22d3ee?style=for-the-badge)](https://peerfile.vercel.app/)
[![Tracker](https://img.shields.io/badge/Tracker-relay--4-34d399?style=for-the-badge)](https://peerfile-api.onrender.com/api/health)
[![Java](https://img.shields.io/badge/Java-21-orange?style=for-the-badge&logo=openjdk)](https://openjdk.org/)
[![Spring Boot](https://img.shields.io/badge/Spring%20Boot-3.5-6DB33F?style=for-the-badge&logo=springboot)](https://spring.io/projects/spring-boot)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react)](https://react.dev/)
[![WebRTC](https://img.shields.io/badge/WebRTC-DataChannel-333333?style=for-the-badge&logo=webrtc)](https://webrtc.org/)
[![Frontend Tests](https://img.shields.io/badge/frontend%20tests-32%2F32%20passing-brightgreen?style=for-the-badge)](#tests)
[![Audit](https://img.shields.io/badge/security-audited-a78bfa?style=for-the-badge)](AUDIT.md)

**[▶ Try it live](https://peerfile.vercel.app/)** · [How it works](#how-it-works) · [Architecture](#architecture) · [API](#api-reference) · [Run locally](#run-locally) · [Roadmap](#roadmap)

</div>

---

## 📸 Screenshots

<div align="center">

![PeerFile feature cards — P2P distribution, 256 KB SHA-256 chunks, rarest-first scheduling, WebRTC + relay](docs/screenshots.png)

*Share a file → get a 10-character room code + QR link → receiver joins → chunks flow peer-to-peer.
Try the live UI at [peerfile.vercel.app](https://peerfile.vercel.app/).*

</div>

## ✨ Features

| | Feature | Detail |
|---|---|---|
| 🧩 | **256 KB chunking** | File split into 256 KB chunks, sent as 16 KiB DataChannel wire frames (Firefox/Safari-safe) |
| 🔐 | **SHA-256 everywhere** | Per-chunk hash verified on arrival (corrupt → re-request) + whole-file hash before Save/Open |
| 🐝 | **Swarm transfers** | Receivers trade chunks with each other *while* downloading and keep seeding afterwards |
| 🎯 | **Rarest-first scheduling** | Least-available chunk first (random tie-breaks), requested from the least-busy holder, 4-wide pipeline |
| ↩️ | **Genuine resume** | Chunk bytes + bitmap in IndexedDB — refresh/rejoin skips completed chunks; bytes deleted on completion or after 24 h abandoned |
| 🛟 | **Relay fallback** | If WebRTC can't open in ~8 s (strict NAT, STUN-only), chunks relay base64 over the tracker WebSocket — validated, rate-limited, nothing stored, clearly labelled in UI |
| ⏯️ | **Transfer controls** | Pause / resume / cancel, live speed + ETA, connection status, watchdog re-request of stuck chunks |
| 📱 | **Easy joining** | Drag-and-drop, multi-file sharing, QR code, shareable `?room=` link, copy code/link, transfer history |
| 🛡️ | **Hardened tracker** | 10-char SecureRandom room codes (~49 bits), 2 h room expiry, per-IP rate limiting, CORS/WS origin allow-list, secret peer tokens, manifest validation, structured API errors |
| 🌐 | **TURN-ready** | STUN by default; TURN via env vars only — no credentials in source |

## 🏗️ Architecture

```mermaid
flowchart TB
    subgraph B1["🖥️ Seeder browser (React 19)"]
        F1["File → 256 KB chunks<br/>SHA-256 manifest"] --> S1["Seeder engine<br/>multi-leecher, backpressure"]
    end
    subgraph T["☕ Spring Boot 3.5 tracker (Java 21)"]
        API["REST API<br/>rooms · join · have · peers"]
        WS["WebSocket signaling<br/>offer / answer / ICE"]
        RELAY["Relay fallback<br/>validated · rate-limited"]
        ROOMS[("In-memory rooms<br/>2 h TTL · peer registry")]
        API --> ROOMS
        WS --> ROOMS
        RELAY --> ROOMS
    end
    subgraph B2["📱 Leecher browser (React 19)"]
        L1["Rarest-first scheduler<br/>4-wide pipeline"] --> IDB[("IndexedDB<br/>chunks + bitmap")]
        IDB --> ASM["Assemble → whole-file<br/>SHA-256 → Save / Open"]
    end
    subgraph B3["🐝 More peers"]
        SW["Swarm peers<br/>download + re-seed"]
    end
    F1 -- "1 · POST /api/rooms (manifest only)" --> API
    L1 -- "2 · POST /api/rooms/{id}/join" --> API
    S1 <-. "3 · signaling" .-> WS
    L1 <-. "3 · signaling" .-> WS
    S1 == "4 · WebRTC DataChannel — chunks direct P2P" ==> L1
    L1 <== "chunks traded both ways" ==> SW
    S1 -. "only if P2P fails: relay chunks" .-> RELAY
    RELAY -. "relay chunks" .-> L1
```

> **Direct P2P is primary:** normally the tracker sees only metadata + signaling, never file
> bytes. Relay mode is the exception — used only when the DataChannel can't open — and even
> then nothing is stored server-side.

## 🔄 How it works

```mermaid
sequenceDiagram
    autonumber
    actor A as Seeder
    participant T as Tracker (Spring Boot)
    actor B as Receiver
    A->>A: Split file into 256 KB chunks, SHA-256 each + whole file
    A->>T: POST /api/rooms — manifest (name, size, chunk hashes)
    T-->>A: Room code (10 chars) + secret peer token
    A->>B: Share code / QR / ?room= link (out of band)
    B->>T: POST /api/rooms/{id}/join
    T-->>B: Manifest + peer list
    A->>T: WebSocket /ws/signaling — register
    B->>T: WebSocket /ws/signaling — register
    B->>T: SDP offer + ICE candidates
    T->>A: Relay offer / ICE
    A->>T: SDP answer + ICE candidates
    T->>B: Relay answer / ICE
    Note over A,B: WebRTC DataChannel opens (direct P2P)
    loop Rarest-first, 4 chunks in flight
        B->>A: Request chunk #n (least-busy holder)
        A-->>B: Chunk in 16 KiB frames
        B->>B: SHA-256 verify → store in IndexedDB → announce "have"
    end
    B->>B: Assemble file, verify whole-file SHA-256
    B-->>A: ✅ Complete — B now seeds for the next peer
    Note over A,B: If DataChannel times out (~8 s): same flow,<br/>chunks relayed base64 via tracker WebSocket
```

### 🧩 Chunk & swarm model

![Rarest-first chunk availability graph and per-chunk pipeline](docs/chunk-graphs.png)

```mermaid
flowchart LR
    subgraph Swarm["🐝 Swarm — everyone downloads AND uploads"]
        P1["Peer A<br/>██████████ 100%"]
        P2["Peer B<br/>██████░░░░ 60%"]
        P3["Peer C<br/>███░░░░░░░ 30%"]
        P4["Peer D<br/>█░░░░░░░░░ 10%"]
    end
    P1 -- "rare chunks first" --> P4
    P2 -- "chunks B has, C needs" --> P3
    P3 -- "chunks C has, D needs" --> P4
    P2 -- "announce have-list" --> P1
```

- **Rarest-first:** the chunk held by the fewest peers is requested first, so no chunk dies
  with a single departing peer. Ties break randomly; the least-busy holder serves it.
- **Swarm seeding:** a receiver starts serving verified chunks immediately and keeps sharing
  after completion (Stop button, or close the tab). Departed peers are dropped by the
  tracker after 45 s away.
- **Watchdog:** chunks that stall are re-requested from another holder; slow-but-arriving
  chunks are never double-requested.

## 🛠️ Tech stack

| Layer | Technology |
|---|---|
| Tracker / signaling | Java 21 · Spring Boot 3.5 (Web, WebSocket, Validation) · Maven · Docker |
| Frontend | React 19 · Vite 6 · WebRTC DataChannels · IndexedDB · `qrcode` |
| Integrity | SHA-256 (Web Crypto) per chunk + whole file |
| Hosting | Frontend on Vercel · Tracker (Docker) on Render |
| Tests | Node test runner (frontend, 32 tests) · JUnit via Maven (backend) |

## 📡 API reference

Base URL (live): `https://peerfile-api.onrender.com` · WebSocket: `wss://peerfile-api.onrender.com/ws/signaling`

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | Status, room count, relay flag, version (`relay-4`) |
| `POST` | `/api/rooms` | Create room from a validated chunk manifest → room code + peer token |
| `GET` | `/api/rooms/{id}` | Fetch room + manifest |
| `GET` | `/api/rooms/{id}/peers` | Light peer list (seeder polling) |
| `POST` | `/api/rooms/{id}/join` | Join a room as a peer |
| `PUT` | `/api/rooms/{id}/peers/{peerId}/have` | Announce held chunks (token required, `204`) |
| `DELETE` | `/api/rooms/{id}/peers/{peerId}` | Leave room (token required) |
| `WS` | `/ws/signaling` | Register, SDP offer/answer, ICE, relay-want / relay-chunk fallback |

Errors are structured JSON: `{ "error": "...", "code": "...", "status": 4xx }`.
Room creation/join are per-IP rate-limited (`429` when exceeded).

## 🚀 Run locally

```bash
docker compose up --build        # tracker :8080, frontend :5173
```

or manually:

```bash
cd backend  && mvn spring-boot:run     # needs Java 21 + Maven
cd frontend && npm install && npm run dev
```

Open two browser windows: share a file in one, enter the room code (or open the QR/link) in the other.

### Environment variables

See [.env.example](.env.example).

| Variable | Where | Purpose |
|---|---|---|
| `VITE_API_URL` | Frontend (build-time) | Tracker REST base URL |
| `VITE_WS_URL` | Frontend (build-time) | Signaling WebSocket URL |
| `VITE_STUN_URL` | Frontend | Optional STUN server |
| `VITE_TURN_URL` / `VITE_TURN_USERNAME` / `VITE_TURN_CREDENTIAL` | Frontend | Optional TURN (short-lived credentials only) |
| `PEERFILE_ALLOWED_ORIGINS` | Backend | CORS + WebSocket origin allow-list |
| `PEERFILE_ROOM_TTL_HOURS` | Backend | Room expiry (default 2) |
| `PEERFILE_MAX_PEERS` | Backend | Max peers per room (default 20) |
| `PEERFILE_RATE_LIMIT` | Backend | Per-IP request limit |

### Deployment

- **Frontend:** Vercel, root directory `frontend`, env `VITE_API_URL` + `VITE_WS_URL` → live at [peerfile.vercel.app](https://peerfile.vercel.app/)
- **Backend:** Render Docker web service, root directory `backend`, health check `/api/health` → [peerfile-api.onrender.com](https://peerfile-api.onrender.com/api/health)

## 🧪 Tests

```bash
cd frontend && npm test   # 32 tests: chunking, scheduling, resume, signaling, relay, swarm, link negotiation
cd backend  && mvn test    # rooms, expiry, validation, signaling (needs Java 21 + Maven)
```

## 📊 By the numbers

| Metric | Value |
|---|---|
| Chunk size / wire frame | 256 KB / 16 KiB |
| Room code | 10 chars, SecureRandom (~49 bits), 2 h expiry |
| Scheduler | Rarest-first, 4 chunks in flight, least-busy holder |
| Relay fallback trigger | DataChannel not open in ~8 s |
| Relay rate limit | ~96 MB/min/peer |
| Frontend tests | 32/32 passing |
| Tracker version | `relay-4` (swarm transfers) |

## 🗺️ Roadmap

- [ ] Redis-backed tracker state (survive restarts, scale horizontally)
- [ ] OPFS streaming assembly for very large files on mobile
- [ ] Optional accounts / private rooms (today: room code is the capability)
- [ ] Hosted TURN for strict-NAT direct transfers without relay
- [ ] Transfer analytics (per-peer speed graph in UI)

## ⚠️ Honest limitations

- Tracker state is **in-memory** — rooms are lost on restart (short-lived by design; Redis is the scale-out path). A sender whose room vanishes mid-outage rejoins/recreates it automatically.
- The **room code is the access capability** — no accounts. Anyone with the code/link can join until it expires (2 h).
- Final file assembly is in memory — very large files may strain mobile browsers (OPFS is next).
- Strict NATs use the tracker **relay fallback** (slower, rate-limited ~96 MB/min/peer) unless a TURN server is configured via env.
- The sender tab must stay open until at least one receiver holds the whole file.

## 📄 Resume bullets

- Built PeerFile, a BitTorrent-style P2P file distribution system: Spring Boot tracker/signaling
  server (WebSocket rooms with TTL + rate limiting, peer registry, validated chunk-manifest API)
  with a React client transferring files peer-to-peer over WebRTC DataChannels.
- Implemented 256 KB chunking with 16 KiB wire framing, per-chunk and whole-file SHA-256
  verification, swarm rarest-first scheduling, IndexedDB-backed resumable downloads,
  pause/resume/cancel, DataChannel backpressure, and an audited, hardened signaling layer
  with automatic relay fallback.

---

<div align="center">

Built by **[Abhishek Dubey](https://github.com/Abhishek102501)** · [Live demo](https://peerfile.vercel.app/) · [Portfolio](https://chiku-portfolio-silk.vercel.app/) · [Security audit](AUDIT.md)

</div>

## Concept animation

An 8-second film of how a transfer works, shown on the site under "File Sharing, Reimagined." It is one
deterministic canvas scene (`frontend/src/concept/scene.js`), so the live player and the exported video match frame for frame.

- Video files: [`MP4`](docs/media/peerfile-concept.mp4) · [`WebM`](docs/media/peerfile-concept.webm) · [`poster`](docs/media/peerfile-concept-poster.jpg)
- Preview: `cd frontend && npm run dev`, then scroll to the bottom of the page
- Re-export after editing the scene (needs ffmpeg):
  `npm i --no-save playwright && npx playwright install chromium && npm run export:concept`
