# Face Enrollment & Verification Architecture

> Layered, code-grounded anti-spoofing docs:
> [`docs/architecture/anti-spoofing.md`](anti-spoofing.md). This file keeps the
> enrollment architecture; that file holds the consolidated per-layer audit.

> **Decisions covered:** D27–D31, D43

## 1. Overview

Face enrollment is an admin-captured flow. The server now generates a real
512-d embedding (MobileFaceNet, with a landmark-based fallback) from the
uploaded photos and compares it against the live embedding during a scan
(`attendance/service.py::submit_scan`). The biometric step remains a
spoof-mitigation signal, not the primary authentication method: student
identity comes from the authenticated account.
Key properties:

- **Admin-enrolled, not self-enrolled** (D28): only administrators may upload face
  photos. Students cannot upload their own face data. Embeddings are generated
  server-side with MobileFaceNet ONNX when available (landmark fallback otherwise).
- **3-photo enrollment** (D43): front, left, right — chosen over 1 (too brittle) and
  5 (diminishing returns).
- **Pull-on-login distribution** (D29): devices fetch the latest embedding on login
  by comparing a version integer; no push/WebSocket infrastructure required.
- **Encrypted at rest** (D28/T9, ADR-101): `students.face_embedding` stores an
  AES-256-GCM `FACEENC1` envelope, not plaintext `FACEEMB1`. A server-side key
  or keyring is required when `DEBUG=false`; reads select by envelope key
  version and failures fail closed.
- **Offline-capable** (D30): the queue stores liveness evidence; the live
  embedding is generated server-side from the submitted image, so only evidence
  and the image sync to the server.

---

## 2. Enrollment Flow (Admin)

```
Admin picks student → Student Management → Enroll face modal
        │
        ▼
┌─────────────────────────────────┐
│  Capture 3 images (file or cam) │
│  1. Front                       │
│  2. Left profile                │
│  3. Right profile               │
└────────────┬────────────────────┘
             │
             ▼
    Server validates non-empty + size, then decodes and runs the quality gates
        │
        ├─ FAIL → 400/422 naming the photo and gate, show reason
        │
        ▼
    All 3 valid
        │
        ▼
Server generates a 512-d embedding (MobileFaceNet, landmark fallback
otherwise), averages front/left/right, and serializes a FACEEMB1 blob
(shared/face_embeddings.serialize_embedding).
        │
        ▼
Encrypts with AES-256-GCM (FACEENC1 envelope, student-id AAD)
        │
        ▼
Stores ONE encrypted envelope in students.face_embedding BYTEA
        │
        ├─ Bumps face_embedding_version
        ├─ Sets face_enrolled_at = NOW()
        ├─ Overwrites any previous enrollment (supersedes old vectors)
        │
        ▼
Enrollment is recorded; scans decrypt and match the live embedding against this blob
```

### 2.1 Quality Gates — Implemented

The six biometric gates now run on both sides. The server is authoritative:
`shared/face_quality.py::assess_image_bytes` decodes the upload and runs detection
then brightness, face-size, centering, sharpness, and eyes-open checks, returning
`FaceQualityResult`. The service raises `InvalidImageException` (400),
`NoFaceDetectedException` (400), `MultipleFacesException` (400), or
`QualityTooLowException` (422) accordingly. The client mirrors the thresholds for
usability (`FaceEnrollmentCamera.svelte`, `features/admin/enrollment/quality.ts`)
but the backend re-validates every upload.

**Error handling note:** the detail passed to each exception names the offending
photo (e.g. `front photo: No face detected`), so the API response and the UI
can point at the specific photo/gate that failed. `NoFaceDetectedException` is
imported at module level in `service.py`; do **not** re-import it locally inside
the `except FaceEmbeddingGenerationError` block — Python would then treat the
name as function-local and raise `UnboundLocalError` before the
`no_face_detected` gate branch could run (the cause of the former generic 500
on camera captures). An unexpected server-side failure surfaces as
`500 internal_error`, which the UI maps to an actionable fallback message.

The frontend validates file extension/size via `facePhotoSchema` and now also runs
canvas-based brightness/sharpness/dimension checks before upload; the live camera
flow only auto-captures when all gates pass.

Both camera previews in the app (admin `FaceEnrollmentCamera.svelte` and the
student liveness scanner `FaceScanner.svelte`) mirror the live video + canvas
with `transform: scaleX(-1)` selfie-style; detection still runs on the original
frames, so landmark coordinates and captured images stay unmirrored.

| Gate          | Condition                                                        | Error Message                                                |
| ------------- | ---------------------------------------------------------------- | ------------------------------------------------------------ |
| Brightness    | Mean pixel luminance in [40, 220] (0–255)                        | "Image too dark / too bright — move to better lighting"      |
| Face size     | Detected face bounding box ≥ 15% of image area                   | "Face too small — move closer to the camera"                 |
| Single face   | Exactly 1 face detected in frame                                 | "Multiple faces detected — ensure only your face is visible" |
| Face centered | Face centroid within 30% of image center (horizontal + vertical) | "Face not centered — look directly at the camera"            |
| Sharpness     | Laplacian variance ≥ 50                                          | "Image blurry — hold steady and retry"                       |
| Eyes open     | Eye aspect ratio (EAR) > 0.2 for both eyes                       | "Please keep your eyes open"                                 |

### 2.2 Storage Format

The stored blob is an AES-256-GCM `FACEENC1` envelope wrapping the real 512-d
`FACEEMB1` binary embedding (`shared/face_embeddings.serialize_embedding`),
generated server-side during enrollment (MobileFaceNet ONNX, landmark
fallback). `shared/face_embedding_crypto.py` is the single crypto
implementation (D28/T9, ADR-101):

- **Envelope:** magic `FACEENC1` · 1-byte envelope version (`1`) · 4-byte key
  version · 12-byte random nonce (fresh per write) · `ciphertext || 16-byte GCM
  tag`. Associated data is the header plus the big-endian student row id, so a
  blob copied to another student's row fails authentication.
- **Key:** `FACE_EMBEDDING_ENCRYPTION_KEY` remains the backward-compatible
  base64-encoded 32-byte single key, separate from `BACKUP_ENCRYPTION_KEY`.
  `FACE_EMBEDDING_ENCRYPTION_KEYS` optionally supplies a JSON map of envelope
  key versions to base64-encoded 32-byte keys; when non-empty, it is
  authoritative and must include `FACE_EMBEDDING_ENCRYPTION_KEY_VERSION`, the
  active write version (default `1`). Production must configure either a usable
  single key or a keyring; malformed entries or a missing active version fail
  Settings validation at boot. Key material values use `SecretStr`, and
  validation errors redact submitted values. In debug an empty configuration
  still boots for non-biometric paths, but enrollment/scan/pull fail closed.
- **Failure handling:** missing key material for an envelope's version,
  unsupported envelope version, unknown format, truncation, tampering, or
  transplanted ciphertext raises a crypto error. Services log it and return 503
  `face_embedding_unavailable`; stored bytes are never overwritten and the
  student is never instructed to re-enroll.
- **Legacy compatibility and rotation:** pre-encryption plaintext `FACEEMB1`
  rows remain readable while a usable key is configured. New writes never
  produce plaintext. The idempotent batched backfill CLI converts legacy rows
  and verifies that none remain; the rotation CLI rewraps envelopes under
  retained older key versions to the active key without changing
  `face_embedding_version` (see §2.3 and Runbook 9).
- **`students.face_embedding`** (BYTEA NULL): encrypted `FACEENC1` envelope
  (or a legacy `FACEEMB1` row before backfill).
- **`students.face_embedding_algorithm`** (TEXT): `mobilefacenet-v1` or
  `mediapipe-v1` (landmark fallback).
- **`students.face_embedding_version`** (INT): monotonic; bumped on every write
  and on revoke/archive. Backfill deliberately leaves it unchanged.

Enrollment persists only the derived encrypted embedding — the source photos
are not stored or retrievable (privacy, D28). The earlier 128-float
`mean`/`angles` JSON design is superseded; verification compares the enrolled
embedding against a server-generated live embedding via cosine similarity (see
§4 / security-model.md).

### 2.3 Rollout, Backfill, and Key Rotation

Deploy encryption-aware code first, then encrypt existing rows with the same
production key or keyring the API uses:

```bash
cd backend
PYTHONPATH=src .venv/bin/python -m features.face_enrollment.backfill_cli
PYTHONPATH=src .venv/bin/python -m features.face_enrollment.backfill_cli --verify-only
```

The CLI processes non-null rows in id-ordered batches, validates and skips
already-encrypted rows without rewriting them, aborts a batch before partial
updates if it finds a bad row, leaves `face_embedding_version` unchanged, and
exits non-zero if any plaintext rows remain. `--verify-only` performs the
plaintext count without writing. See [runbooks.md](../operations/runbooks.md)
Runbook 8 for the operational procedure.

For key rotation, keep all key versions needed by stored rows in
`FACE_EMBEDDING_ENCRYPTION_KEYS` and select the destination version with
`FACE_EMBEDDING_ENCRYPTION_KEY_VERSION`, then rewrap and verify:

```bash
PYTHONPATH=src .venv/bin/python -m features.face_enrollment.rotation_cli --batch-size 100
PYTHONPATH=src .venv/bin/python -m features.face_enrollment.rotation_cli --verify-only
```

Rotation authenticates each row with its recorded key version, commits
id-ordered batches using compare-and-swap updates, preserves
`face_embedding_version`, and refuses plaintext rows (backfill them first).
`--verify-only` reports per-version counts and exits non-zero while any
plaintext or non-active-version rows remain. Restart API instances with both
old and new keys still configured to clear the five-minute process-local
embedding cache before retiring old keys, and retain retired keys for database
backup restores. See [Runbook 9](../operations/runbooks.md#runbook-9-rotate-face-embedding-encryption-keys).

### 2.4 Supporting Columns

| Column                            | Type             | Purpose                                       |
| --------------------------------- | ---------------- | --------------------------------------------- |
| `students.face_embedding`         | BYTEA NULL       | AES-256-GCM `FACEENC1` envelope wrapping the 512-d `FACEEMB1` embedding |
| `students.face_enrolled_at`       | TIMESTAMPTZ NULL | Timestamp of last enrollment                  |
| `students.face_embedding_version` | INT DEFAULT 0    | Monotonic version; incremented on every write |

---

## 3. Distribution: Pull-on-Login (D29)

Embeddings are **never pushed** to student devices. Instead:

```
Student logs in
    │
    ▼
Client checks cached version (IndexedDB)
    │
    ├─ Cache miss → GET /student/me/face-embedding
    │                 Server decrypts the stored envelope and returns
    │                 { embedding: <base64 plaintext FACEEMB1 blob>, version: N }
    │                 Client stores in IndexedDB, encrypted with device WebCrypto key
    │
    ├─ Cache hit, version == N → no-op
    │
    └─ Cache hit, version != N → GET /student/me/face-embedding
                                  Re-download, overwrite local cache
                                  (also covers a client-ahead version left
                                  behind by a DB reset/restore)
```

### 3.1 Device Cache Format

Stored in IndexedDB (encrypted at rest via WebCrypto device key):

```json
{
  "embedding": "<base64 iv+ciphertext; server returned the decrypted FACEEMB1 payload>",
  "version": 42,
  "cached_at": "2026-08-25T10:30:00Z"
}
```

⚠ **Correcting §2.1's counterpart — the device key is not derived from a salt or
passphrase.** The client calls `crypto.subtle.generateKey()`, producing a non-extractable
AES-GCM `CryptoKey` that it stores directly as a `CryptoKey` in IndexedDB. There is no salt,
no user passphrase, and no keychain step. (IndexedDB can hold a non-extractable key, which is
what makes this safe without a passphrase — and the encrypt-before-cache step is real
(`encryptBlob`, a random IV per write). Server-side at-rest encryption is covered in §2.2
and ADR-101.)

The API response is the server-decrypted `FACEEMB1` payload; it is encrypted in transit by
TLS and encrypted before cache by the client. The raw embedding never touches localStorage
unencrypted.

### 3.2 Re-enrollment Policy

- When an admin re-enrolls a student (new 3-photo upload), the server
  **overwrites** the existing embedding blob and increments
  `face_embedding_version`.
- The next time the student logs in, the pull-on-login handshake detects the
  version bump and re-downloads the new embedding.
- Historical attendance records retain the `face_match_score` computed at scan
  time; re-enrollment does not retroactively alter past scores.

### 3.3 Revocation Policy

| Trigger                                | Action                                                    |
| -------------------------------------- | --------------------------------------------------------- |
| Student archived (`is_active = false`) | `face_embedding` set to NULL, `face_embedding_version` incremented, and the in-process embedding cache invalidated (`student/service.py::archive`) |
| Admin manually revokes face data       | **Reachable** via `DELETE /admin/face-enrollment/{student_id}` (clears blob, bumps version, invalidates cache) |
| Student graduates / transfers out      | Handled by archive flow above                             |

Both triggers increment the version rather than leaving it alone: that is what invalidates a
cached copy on the device. Both also invalidate the server-side `get_face_embedding_cached`
entry, so a revoked/archived student cannot be matched from a stale in-process copy. The
original row claiming the version is "NOT reset" was wrong — archive bumps it, same as the
revoke path it was contrasted with.

When `face_embedding IS NULL`, the scan is refused before liveness runs:
`AttendanceService._require_face_enrollment` raises 403 `face_not_enrolled`.
Stored bytes are decrypted and format-validated before stub checks,
deserialization, and the durable attempt counter: a missing key or missing key
version, tampered/transplanted ciphertext, unsupported envelope version, or
unknown format (including legacy JSON stubs) fails closed with 503
`face_embedding_unavailable`, is logged, leaves the stored row untouched, and
consumes no attempt. Re-enrollment is required for an unenrolled student; there
is no liveness-only path.

---

## 4. Verification Flow (During Scan)

The current scan integration is D27 step 4 as amended by ADR-083:

```
Step 1: Verify session code → session config fetched
Step 2: Confirm student ID → resolved from the authenticated account (no QR)
Step 3: GPS geofence validation (client pre-check; server re-validates)
Step 4: Face liveness challenge; server computes face match from submitted image
Step 5: Write attendance record
```

### 4.1 Liveness Challenge (D31)

A **fixed sequence** — no randomization. The shipped UI walks through six
prompts (blink → turn left → center → turn right → center → done), while the
evidence contract carries the three core signals:

1. **Blink** — user closes and opens eyes; EAR drops below threshold then recovers
2. **Turn left** — user rotates head ~30° left; detected via face mesh landmark shift
3. **Turn right** — user rotates head ~30° right

The two center prompts are client-side guidance between turns; they are not
separate server-side checks.

All processing is **client-side** via MediaPipe FaceLandmarker WASM. The client
generates:

```json
{
  "liveness_evidence": {
    "blink_detected": true,
    "head_turn_left": true,
    "head_turn_right": true,
    "ear_samples": [0.18, 0.31, 0.29, 0.33],
    "pnp_evidence": { "yaw": 12.5 }
  }
}
```

This evidence bundle is sent to the server with the scan request. Server-side
grading checks the submitted heuristic signals (three booleans, the EAR mean,
and non-empty PnP evidence); it does not observe the user. See
[security-model.md](security-model.md) *Client-Asserted Biometrics*.

### 4.2 Embedding Comparison — Implemented

Enrollment stores a real `FACEEMB1` embedding wrapped in the `FACEENC1`
envelope. During a scan the server resolves the student from the token, decrypts
`students.face_embedding` (before the durable attempt counter), and generates
the live embedding server-side from `live_face_image` via MobileFaceNet
(landmark fallback). When the image is absent it accepts the client-supplied
`live_face_embedding` as a fallback. It then computes
`cosine_similarity(ref_emb, live_emb)`. The resulting score drives the bands in
§4.3. Missing key material for the stored key version or a tampered/unsupported
blob returns 503 `face_embedding_unavailable` without consuming an attempt.
The image is client-captured, so the server cannot verify its provenance.

### 4.3 Score Bands & Outcomes

These bands apply to the **server-computed** similarity between the enrolled and
live embeddings (no longer a client-submitted score):

| Score Range                            | Outcome         | Action                                                                                                                                                                                                                          |
| -------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ≥ `FACE_MATCH_THRESHOLD` (0.70)        | **Pass**        | Proceed to step 5; record `face_match_score`                                                                                                                                                                                    |
| `FACE_REVIEW_BAND_LOW` (0.65) – 0.70 | **Review flag** | Proceed to step 5 (record saved) and route the record to the admin liveness review queue. There is no per-angle re-check. |
| < `FACE_REVIEW_BAND_LOW` (0.65)        | **Fail**        | Scan **rejected** with `403 face_mismatch`; no attendance row is written; student may retry. |

Thresholds are configurable via environment variables:

| Variable                 | Default | Description                                            |
| ------------------------ | ------- | ------------------------------------------------------ |
| `FACE_MATCH_THRESHOLD`   | `0.70`  | Score at or above which the computed similarity auto-passes |
| `FACE_REVIEW_BAND_LOW`   | `0.65`  | Lower bound of the review band                         |
| `FACE_EMBEDDING_VERSION` | `1`     | Embedding format version (for future model migrations) |
| `FACE_EMBEDDING_ENCRYPTION_KEY` | — | Legacy single base64 32-byte at-rest key; used when no keyring is configured |
| `FACE_EMBEDDING_ENCRYPTION_KEYS` | _(unset)_ | Optional JSON map of key versions to base64 32-byte keys; authoritative when non-empty |
| `FACE_EMBEDDING_ENCRYPTION_KEY_VERSION` | `1` | Active envelope key version; must exist in the keyring when configured |

### 4.4 Offline Verification (D30)

When the device is offline:

1. The client performs the liveness challenge; no embedding comparison is
   performed.
2. `liveness_evidence` and the captured `live_face_image` are stored in the
   local sync queue (the client may also queue a `live_face_embedding`
   fallback).
3. On sync, the server resolves the student from the token, grades the
   evidence, and computes cosine similarity between the enrolled and live
   embeddings.
4. There is no enrolled-embedding version check in the scan path today; a future
   implementation must add one before claiming offline biometric verification.

---

## 5. Evidence Bundle Schema

Submitted with every scan request (online or queued offline):

```json
{
  "student_number": "24-2111",
  "session_id": 582,
  "gps": {
    "lat": 10.3157,
    "lng": 123.8854,
    "accuracy": 8.2
  },
  "liveness_evidence": {
    "blink_detected": true,
    "head_turn_left": true,
    "head_turn_right": true,
    "ear_samples": [0.18, 0.31, 0.29, 0.33],
    "pnp_evidence": {
      "yaw": 12.5
    }
  },
  "live_face_image": "<base64 captured frame>",
  "scanned_via": "qr_camera",
  "scanned_at": "2026-08-25T07:12:33Z"
}
```

`student_number` is a confirmation check only — the server resolves the student
from the bearer token. `scanned_via` defaults to `qr_camera` because the SPA does
not send it today. The SPA sends `live_face_image`; the server generates the live
embedding from it (MobileFaceNet, landmark fallback) and compares it to the
enrolled template. `live_face_embedding` remains an optional client-supplied
fallback for queued or non-SPA clients.

The server stores the full bundle in `attendance_records.liveness_evidence`
(JSONB) and the numeric score in `attendance_records.face_match_score`
(NUMERIC(5,4)). Key names match the scan request contract in
[api-contracts.md](api-contracts.md).

---

## 6. API Endpoints

| Method | Path                                         | Role    | Description                                                                               |
| ------ | -------------------------------------------- | ------- | ----------------------------------------------------------------------------------------- |
| POST   | `/admin/face-enrollment/{student_id}`        | Admin   | Upload 3 images (multipart); server validates quality gates, generates a `FACEEMB1` embedding (MobileFaceNet, landmark fallback), and stores it AES-256-GCM encrypted |
| GET    | `/admin/face-enrollment/{student_id}`       | Admin   | Check enrollment status, version, enrolled_at (returns `{ enrolled, face_enrolled_at?, face_embedding_version? }`) |
| DELETE | `/admin/face-enrollment/{student_id}`       | Admin   | Revoke enrollment: clears the blob, nulls `face_enrolled_at`, bumps `face_embedding_version`, invalidates cache (204) |
| GET    | `/student/me/face-embedding`                 | Student | Version-gated pull; decrypts and returns plaintext `FACEEMB1` + version whenever the client's cached version differs from the server's (a client-ahead version re-syncs after a DB reset/restore) |

`GET /student/me/face-embedding` returns **404 `face_embedding_not_found`** when the student has
no embedding. That code is defined in `features/student/exceptions.py` (not `face_enrollment`’s) and
is documented in `api-contracts.md`, but was missing from this table.

The enrollment feature raises `invalid_image` (400, empty/oversized/undecodable),
`no_face_detected` (400), `multiple_faces` (400), `quality_too_low` (422), and
`face_embedding_unavailable` (503, key/encryption operational failure) — see §2.1.
The student pull and scan also raise 503 `face_embedding_unavailable` on decryption/
format failures and 404 `face_embedding_not_found` on a missing row.

---

## 7. Known Limitations

| Limitation         | Status                | Notes                                                                                                                                                                                                                      |
| ------------------ | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server-side face matching | **Implemented** | The live embedding is generated server-side (MobileFaceNet, with landmark fallback) from the submitted image, then compared via cosine similarity against the stored enrolled embedding; thresholds `FACE_MATCH_THRESHOLD` (0.70) / `FACE_REVIEW_BAND_LOW` (0.65). Provenance remains client-asserted. |
| Sibling confusion  | **Partially mitigated** | Server-side matching now runs, but no PAD CNN; twin separation remains an accepted risk (D31). |
| Photo/video replay | Partially mitigated   | The fixed blink + turn challenge raises the cost of casual replay, but the evidence is client-asserted; a modified client can forge it. Video replay remains a theoretical vector (acknowledged).                          |
| Model staleness    | Implemented           | Enrollment now generates a real 512-d embedding (MobileFaceNet ONNX, landmark fallback). If the model or algorithm changes, bump `FACE_EMBEDDING_VERSION` and re-enroll the roster. |
| Key rotation       | **Implemented** | A versioned keyring reads old and active keys; new writes use the active version. Run `features.face_enrollment.rotation_cli` to rewrap older envelopes in batches and verify remaining versions. Retain old keys for backup restores; see [Runbook 9](../operations/runbooks.md#runbook-9-rotate-face-embedding-encryption-keys). |

---

## 8. Cross-References

| Topic                       | Document                                       |
| --------------------------- | ---------------------------------------------- |
| Scan flow integration       | [offline-first.md](offline-first.md)           |
| Security threat model       | [security-model.md](security-model.md)         |
| Database schema             | [migration-strategy.md](migration-strategy.md) |
| Data flow diagrams          | [data-flow.md](data-flow.md)                   |
| Student manual (scan steps) | `docs/guides/student-manual.md`                |
| Admin manual (enrollment)   | `docs/guides/admin-manual.md`                  |
| Face enrollment guide       | `docs/guides/face-enrollment-guide.md`         |
