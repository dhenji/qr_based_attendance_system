# 07 — Integrations and Background Processing

## Face embedding generation

- `shared/face_embedding_generator.py::generate_embedding_from_image(content)` —
  MobileFaceNet ONNX (512-d) when available, landmark fallback.
- `shared/face_embeddings.py` — `cosine_similarity`, `serialize_embedding`/
  `deserialize_embedding` (header `FACEEMB1`, dims 128/512),
  `embedding_from_base64`, `is_stub_embedding`.
- `shared/face_embedding_crypto.py` — AES-256-GCM `FACEENC1` envelope
  (`encrypt_face_embedding`/`decrypt_face_embedding`, student-id AAD, fresh
  nonce per write). Reads select the envelope key version from the configured
  keyring (or legacy single key) and writes use the active version. Enrollment
  encrypts before storing; scan and the student pull decrypt first; legacy
  plaintext `FACEEMB1` rows remain readable until the backfill CLI converts
  them, and `features.face_enrollment.rotation_cli` rewraps old key versions.
  Missing key material/versions or corrupt envelopes return 503
  `face_embedding_unavailable`.
- Enrollment gate: `student.face_embedding is None` → 403 `face_not_enrolled`.
  Non-null stored bytes are decrypted and format-validated before stub checks
  and deserialization; decryption/unknown-format failures raise 503
  `face_embedding_unavailable` without consuming an attempt. The post-decryption
  stub/deserialization checks remain as defense in depth; malformed client
  `live_face_embedding` input still raises `StubEmbeddingException`.

## MediaPipe quality gates

- `shared/face_quality.py::assess_image_bytes` — 6 gates: decode, detection,
  single face, brightness, face size, centering, sharpness, eyes open.
  Thresholds: `BRIGHTNESS_MIN/MAX`, `FACE_SIZE_MIN_RATIO`, `CENTERING_MAX_OFFSET`,
  `SHARPNESS_MIN_VARIANCE`, `EAR_MIN`. Used by face enrollment.

## Email

- `shared/email.py` — stdlib `smtplib`, never raises; empty `SMTP_HOST` skips.
- Excuse notifications use `features/excuse/notifications.py` builders +
  `ExcuseService` dispatch (not attendance scan).

## Cron risk batch

- `core/scheduler.py` owns APScheduler; job body
  `analytics/batch.py::run_scheduled_risk_batch` (02:00) commits its own tx.
- `RISK_BATCH_WORKERS` shards scoring (`analytics/batch.py`).

## Sync replay

- Client drains `attendance_queue` (decrypting each AES-256-GCM payload envelope
  under the shared device key; legacy plaintext rows migrate on read, and
  unreadable rows preserve ciphertext as `rejected` for retry/discard); POST
  with `X-Idempotency-Key`; server
  `_get_active_session(..., allow_expired=True)` when key present
  (`attendance/service.py:407`).
- Stale gate: `_maybe_record_sync` queues only when
  `(now - scanned_at) > SYNC_STALE_SECONDS` (60 s).
- Idempotency TTL 900 s, process-local.
