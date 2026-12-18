# 02 — Presentation Layer

## Scan page steps

`frontend/src/routes/student/scan/+page.svelte` drives a 4-step state machine:
`entry` → `confirm` → `location` (only when geofence required) → `liveness`.

- Entry: QR camera (`QRScanner.svelte`) or manual code; `verifyCode()`
  calls `verifySessionCode()` and caches session config (`cacheSession`).
- Confirm: prefill `idNumber` from profile; `checkId()` calls
  `precheckScan()` (enrollment + duplicate gate). Offline skips the gate.
- Location: `requestGps()` uses `requestBestPosition()` (watchPosition, up to
  3 fixes, early stop at accuracy ≤ 50 m); shows accuracy, distance, radius,
  within/outside. `Continue` disabled while locating or outside geofence.
- Liveness: `FaceScanner.svelte` runs MediaPipe FaceLandmarker WASM; on
  completion `handleLivenessComplete()` → `doSubmit()`.

## Scan page components

The page keeps orchestration only — step state, network calls (session verify,
precheck, submit, GPS acquisition), timers, `precheckSeq`/load-token ordering,
`?code=` auto-verify, and the single window-level Escape handler
(`<svelte:window onkeydown={onOverlayKeydown}>`). Its steps live in a route-local
`components/` directory and take callbacks (ADR-096):

| Component | Responsibility |
| --- | --- |
| `ScanEntryStep.svelte` | QR camera toggle, image upload (`html5-qrcode` `scanFile`), manual code entry; owns only the local upload indicator and file input |
| `SessionConfirmation.svelte` | Verified session ticket, attempt budget, classroom map, Confirm/Cancel; renders the step's `scanError` and the missing-ID footnote below the buttons |
| `LocationCheckCard.svelte` | Permission state, acquired fix, accuracy/distance/radius messaging, Retry/Cancel/Continue; receives `locationAccepted` from the page so Retry visibility and Continue can never drift |
| `LivenessStep.svelte` | Hosts `FaceScanner` and the explanatory copy; forwards completed evidence |
| `ScanResultOverlays.svelte` | Success receipt, offline-queued receipt, and failure overlay (attempt limit, already scanned, precheck/liveness retry) |
| `ScanQueueBanner.svelte` | Offline banner and terminal-rejection card from the outbox |
| `CameraPermissionDialog.svelte` | Camera permission prompt; `trapFocus` keeps Tab inside, Escape stays with the page |

`ScanQueueBanner` and `ScanResultOverlays` are presentational: the page owns
flush/retry/discard, the success auto-dismiss timer, and navigation.

## Liveness components

- `frontend/src/lib/features/liveness/components/FaceScanner.svelte` — blink +
  head-turn challenge; selfie-mirrored preview; 6-step progress indicator.
- `frontend/src/lib/features/liveness/components/QRScanner.svelte` — session code
  scan (camera/upload).
- `frontend/src/lib/features/liveness/service.ts` — `verifySessionCode`,
  `precheckScan`, `submitAttendanceScan`, `validateGPS`.
- `frontend/src/lib/features/liveness/errors.ts` — `SCAN_ERROR_MESSAGES`,
  `toScanMessage()` (centralized error copy).

## Sync queue

- `frontend/src/lib/features/sync/service.ts` — IndexedDB `attendance_queue`;
  `enqueue`, `flushQueue`, `getPendingCount`, `getRejected`, `retryDelayMs`;
  queue payloads are stored as AES-256-GCM envelopes (`sync/queueCrypto.ts`,
  T13/ADR-102), with legacy plaintext rows migrated on read/update.
- `frontend/src/lib/features/sync/db.ts` + `deviceCrypto.ts` — shared
  IndexedDB stores and the non-extractable device key/crypto helpers (also used
  by the face cache).
- `frontend/src/lib/features/sync/outbox.svelte.ts` —
  `createOutboxController()` is the page's reactive view of that queue:
  `pendingCount`, `rejectedItems`, `flushing`, plus `refresh`, `flushNow`,
  `retryRejected`, `discardRejected`, `ensureBackgroundSync`, `dispose`. It is a
  UI wrapper, never a second queue. `dispose()` (called from the page's
  `onDestroy`) sets a `disposed` flag so a drain that finishes after unmount
  cannot schedule another backoff retry.
- Backoff: `min(30s * 2^retry_count, 30 min)` (`retryDelayMs`).
- `registerOutboxSync()` relays Service Worker `FLUSH_OUTBOX` messages.

## GPS utilities

- `frontend/src/lib/shared/utils/geo.ts` — `requestBestPosition`,
  `calculateDistanceMeters`, `clamp`, `getAccuracyStatus`, `isLowAccuracy`.

## Error display

- `scanError` shows only when `step !== 'confirm'`; `.error` is styled as an
  alert banner on each surface (`+page.svelte` for the global block,
  `SessionConfirmation.svelte` for the confirm-step slot, `LocationCheckCard.svelte`
  for the location step). Backend codes map via `toScanMessage()`.
- Rejected scan (`result.status === 'rejected'`) shows the permitted-time-window
  copy, never a raw backend message.
- `session_not_started` copy: "Please wait until the scheduled start time."
