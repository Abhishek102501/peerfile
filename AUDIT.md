# PeerFile Technical Audit (2027-01-01)

Scope: full frontend, backend, signaling, chunking/hashing, deployment config.
Method: source inspection of every file; fixes implemented locally, **not pushed/deployed**.

## Confirmed bugs (root cause → fix)
1. **Invalid room crash** `Cannot read properties of undefined (reading 'find')` — frontend trusted
   tracker error body `{error}` as a Room; `room.peers` undefined. → `api()` helper throws on
   non-2xx with server message; `validateRoom()` checks shape/manifest before any `.find`;
   room-code format validated client-side; clear error banner.
2. **Transfer stuck at 0% (signaling race)** — offer sent before seeder registered on WS was
   silently dropped by tracker; ICE candidates arriving before remote description were lost.
   → signaling queue until WS open, ICE queue until remote description set, tracker replies
   `peer-offline`, 30s connect timeout with actionable message, bounded WS reconnect (5, backoff).
3. **256 KiB DataChannel messages** exceed some browsers' SCTP message limits (Firefox/Safari)
   → 16 KiB sub-framing (index/offset/total header) + reassembly; backpressure via
   `bufferedAmountLowThreshold` event instead of pure polling.
4. **Resume was fake** — bitmap persisted but chunk bytes were memory-only; after refresh,
   `finish()` assembled `undefined` parts. → chunks persisted in IndexedDB; bitmap reconciled
   against stored bytes on rejoin; genuine resume after refresh.
5. **Empty files rejected** — backend `@NotEmpty chunks`. → empty manifest allowed end-to-end.
6. **No seeder check** — join crashed/misbehaved if sender left. → explicit error.
7. **Duplicate requests/joins** — double-click Join, duplicate chunk delivery, duplicate peer
   entries. → active-download guard, duplicate chunk ignore, idempotent join (already partly),
   in-flight window (4 parallel) + 20s watchdog re-request for lost chunks/sender disconnect.
8. **Poll/link leaks** — seeder poll interval never cleared, links never closed. → cleanup on
   unmount/cancel; one link per peer (seeder now serves multiple leechers; leecher connects to
   all seeders and schedules rarest-first across them).
9. **Bitmap deserialize** length mismatch / spread stack overflow on large bitmaps. → bounded copy.
10. **Backend validation gaps** — nested manifest not `@Valid`, chunk index/size/hash unchecked,
    unbounded have-list, unlimited peers. → nested validation, SHA-256 pattern, manifest
    consistency (sequential indexes, sizes sum, count), have-list filtering, max peers (409).
11. **Guessable room codes** — 8 hex chars (32-bit), no expiry, no rate limit. → 10-char
    unambiguous alphabet (~49 bits, SecureRandom), 2h TTL + purge, per-IP rate limit on
    create/join (429), structured errors `{error, code, status}`.
12. **CORS/WS `*`** → allow-list from `PEERFILE_ALLOWED_ORIGINS` (prod frontend + localhost dev).
13. **Signaling spoofing** — any client could relay as any peer into any room. → room must exist,
    sender must be registered under claimed id, type allow-list, 64 KiB cap, session removal
    only if still owner, synchronized sends.

## Potential issues / missing features → implemented
- TURN support via env (`VITE_TURN_URL/USERNAME/CREDENTIAL`), STUN configurable; no credentials in source.
- Pause/resume/cancel, speed + ETA, connection status, drag-and-drop, multi-file share
  (one room per file), file preview (name/size/type), copy code/link, QR code (qrcode lib),
  shareable `?room=` link, local history + clear, keyboard/ARIA accessibility, mobile layout.
- Corrupt chunk: per-chunk SHA-256, bounded retries (5), whole-file SHA-256 before save (kept).

## Tests actually executed
- Frontend unit: **12/12 pass** (`npm test`) — chunking, rarest-first, bitmap (+mismatch),
  availability, validateRoom (error body/valid/empty/mismatch), room-code regex, ICE env, frame size, formatBytes.
- Frontend production build: **succeeds** (`npm run build`, 268.8 kB JS / 86.8 kB gzip; qrcode added).
- Backend tests: **NOT run — no Java/Maven in this environment.** Test file updated/expanded
  (create/join/duplicate, rarest-first, unknown room, empty file, inconsistent manifest,
  expiry, room-full, have-filtering); run `cd backend && mvn test` before deploying.
- `npm audit`: endpoint blocked by registry policy in this environment — not executed.
- E2E (two tabs/devices/networks/browsers, large files, refresh mid-download): **not executed**
  here; needs manual/browser testing after deploy. Do not claim otherwise.

## Remaining limitations
- Tracker state in-memory: rooms lost on backend restart (Redis evaluated — deferred; free-tier
  simplicity, rooms are short-lived by design; add Redis only if multi-instance needed).
- No accounts/auth: room code is the capability; anyone with code can join until expiry.
- Whole-file SHA-256 + final Blob assembly hold file in memory; very large files (>~500 MB)
  may OOM on mobile. OPFS streaming assembly is the next step.
- STUN-only by default: strict NATs need TURN (env-ready; provider credentials are user's decision/cost).
- Rate limiter is per-instance in-memory; behind a proxy, `getRemoteAddr` is the proxy IP —
  configure forwarded-header handling if deploying behind one.
- Multi-file receive is one room at a time; sender tab must stay open (inherent to P2P).

## Deployment notes
- Frontend env: `VITE_API_URL`, `VITE_WS_URL` (wss), optional TURN vars — see `.env.example`.
  Localhost fallbacks remain for local dev only; production must set env (already set on Vercel).
- Backend env: `PEERFILE_ALLOWED_ORIGINS`, `PEERFILE_ROOM_TTL_HOURS`, `PEERFILE_MAX_PEERS`, `PEERFILE_RATE_LIMIT`.
- Suggested commits: `fix: validate tracker responses, signaling race, 16KiB framing, IndexedDB resume`
  · `feat: pause/resume/cancel, QR/share link, drag-drop, history, speed/ETA`
  · `security: room TTL, rate limiting, CORS allow-list, signaling identity checks`
