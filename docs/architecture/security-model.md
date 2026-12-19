# Security Model

> Layered, code-grounded anti-spoofing docs:
> [`docs/architecture/anti-spoofing.md`](anti-spoofing.md). This file keeps the
> threat model; that file holds the consolidated per-layer audit.

> Threat model, mitigations, and security posture for the QR-Based Attendance
> System. Every mitigation cites the governing decision from the
> [decision log](../project/decision-log.md).

---

## Threat Model

| #   | Threat                                                     | Severity | Mitigation                                                                                                                                                                                                                          | Decision                                 |
| --- | ---------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| T1  | **Buddy punching** — student scans for absent friend       | High     | Sequential scan: authenticated identity (JWT) → session code → student-ID confirmation → GPS geofence → liveness → server-side face match. Identity, session, geofence, and embedding comparison are server-enforced; `student_number` is comparison-only. Liveness evidence is client-generated but server-graded. | D27, D31, ADR-083 |
| T2  | **Photo/video replay** — student shows phone photo of face | High     | Liveness challenge (blink → turn left → center → turn right → center) with MediaPipe FaceLandmarker WASM in the client. The server grades the *submitted* evidence and compares the live embedding to the enrolled template. This stops an honest client from being tricked, not a determined one. | D31                                      |
| T3  | **QR relay** — student sends session code/QR to off-site friend | Medium   | GPS geofence (Haversine) validates student device location against course/session coordinates. Offline scans validated on sync; `session_expired` rejection for late submissions.                                                   | D12, D16, D27                            |
| T4  | **Sibling confusion** — twin/brother scans                 | Low      | Partially mitigated. Server-side cosine similarity now runs against the enrolled embedding, but no PAD CNN and provenance remains client-asserted. Acknowledged by instructor as accepted risk. | D31, ADR-068                      |
| T5  | **GPS spoof** — fake GPS coordinates                       | Medium   | Client-side GPS validation is UX-only; server re-validates on sync. Device integrity attestation (future). Known gap: spoofed GPS passes server check if `scanned_at` is valid. Accepted for MVP.                                   | — (no formal decision; MVP-accepted gap) |
| T6  | **Token theft** — JWT stolen                               | High     | Short-lived JWTs (15 min access, 7 day refresh). MFA available via TOTP, revocable by the user. Argon2id for password hashing. Account lockout after failed attempts. Revocation is coarse: a per-account `token_version` bump (logout, password change/reset, MFA disable) invalidates every outstanding token — see *Password & Account Security*. | D32                                      |
| T7  | **Session code brute-force**                               | Medium   | HMAC-derived 8-char codes from a server-only secret. 62^8 ≈ 2.18 × 10^14 possibilities. The verify endpoint is rate-limited at 10 attempts/min per IP (`VERIFY_CODE_RATE_LIMIT_*`, `student/router.py`). Codes expire with the session. | D18 |
| T8  | **Offline scan manipulation** — modify `scanned_at`        | Medium   | Server compares `scanned_at` against `session.expires_at`. Expired → `rejected` with reason `session_expired`. Client timestamp is untrusted input.                                                                                 | D16                                      |
| T9  | **Embedding theft from device or database**                | Medium   | Client cache encrypted at rest in IndexedDB via WebCrypto AES-GCM with a device-generated non-extractable key. Server rows use AES-256-GCM `FACEENC1` envelopes (fresh nonce, key version, student-id AAD); a versioned keyring reads retained key versions while writes use the active key. Missing keys and tampering fail closed with 503. Legacy plaintext rows are converted by the backfill CLI; older encrypted versions are rewrapped by the rotation CLI (ADR-104). | D28, ADR-101, ADR-104 |
| T10 | **Excuse abuse** — student fabricates excuse               | Low      | Excuse requests require professor approval. Prof-initiated excuses have audit trail (`excused_by`, `excused_at`). Evidence attachments stored immutably in S3-compatible storage.                                                   | D20, D21, D24                            |
| T11 | **Man-in-the-middle**                                      | Medium   | HTTPS everywhere (production). CORS restricts frontend origin. Session QR payloads are **unsigned JSON** — the HMAC derives the *code*, not the payload, so a payload is tamperable by anyone who can read it (D18).                                                                                                                | D18                                      |
| T12 | **DB dump exfiltration**                                   | High     | Backups encrypted AES-256-GCM **in-process** (`cryptography`): one random PBKDF2-HMAC-SHA256 salt per file, 1 MiB independently authenticated chunks, index-bound nonces/AAD — wrong keys, tampering, truncation and reordering fail closed. Key from env (`BACKUP_ENCRYPTION_KEY`); rotation tracked via `encryption_key_version`. | D39                                      |
| T13 | **Queued scan payload theft from device**                   | Medium   | `attendance_queue` scan payloads (captured face image, liveness evidence, GPS, student/session identifiers, timestamp, idempotency key) are AES-256-GCM encrypted at rest under the same non-extractable device key as `face_embeddings` (`{ v: 1, iv, ciphertext }`, fresh 12-byte IV per write, row id+type AAD); only retry/display metadata stays plaintext. Unreadable/tampered rows preserve ciphertext and become `rejected` with a clear error for retry/discard; legacy plaintext rows migrate on decode, and no write path falls back to plaintext. Key creation is single-flighted, Web-Locked when available, and atomically added. | ADR-102 |
| T14 | **XSS / clickjacking / MIME confusion**                     | Medium   | Nonce-based CSP blocks inline scripts and event handlers; `X-Frame-Options: DENY` blocks framing, `nosniff` blocks MIME confusion, and `Referrer-Policy` limits URL leakage. XSS can still read `localStorage` tokens until the Phase 10 HttpOnly-cookie migration (D51). | ADR-097 |

---

## HMAC Session Code Scheme (D18)

```
secret (from env, server-only)
   │
   ▼
HMAC-SHA256(secret, session_id)
   │
   ▼
Base62-truncate to the first 8 chars → session code
   │
   ▼
Stored in sessions.session_code (unique, indexed)
   │
   ▼
QR payload = unsigned JSON {v, code, offering, radius, pw, lw}
   │          (the HMAC above produced `code`; the payload is not signed)
   ▼
Student enters session code (or scans a session QR if one is available) → server verifies
```

**Properties:**

- Codes are non-sequential, non-guessable
- Same session always produces same code (deterministic HMAC)
- Different sessions produce different codes (session_id input)
- Codes are invalidated when session expires (server rejects)

---

## Authentication & Authorization

### Claim-Based Registration (OTP)

1. Admin imports student/professor record with email
2. User visits `/auth/register` → enters email → receives 6-digit OTP via email, then supplies the answer to the security question it returns. Registration is **two** calls (`POST /auth/otp/request`, then `POST /auth/register`) and `security_question` + `security_answer` are mandatory.
3. OTP verified → user sets password → account activated
4. One-time use; OTP expires after 5 minutes; invalidated after `OTP_MAX_ATTEMPTS` (default 5) wrong guesses (`400 otp_max_attempts`)

### JWT Structure

```json
{
  "sub": "user_id",
  "role": "student|professor|admin|super_admin",
  "exp": 1724592000,
  "iat": 1724591100
}
```

- Access token: 15-minute expiry
- Refresh token: 7-day expiry, returned in `TokenResponse` body (D51); httpOnly cookie form deferred to Phase 10 (same-origin HTTPS)
- MFA login gating (D51): if `user.mfa_enabled`, `POST /auth/login` returns `{mfa_pending: true, preauth_token}` (5-min JWT `type="preauth"`, grants no access); `POST /auth/mfa/verify` exchanges `{preauth_token, code}` for full token pair
- Login OTP (mandatory second factor): a password-OK login returns `{otp_pending: true, otp_token}` (5-min JWT `type="login_otp"`, grants no access) plus a 6-digit emailed code, except students/professors with MFA who keep the TOTP path; `POST /auth/login/verify` exchanges the grant + code for tokens (admins with MFA get an MFA challenge instead: OTP then TOTP). Wrong codes capped at 5 per email inside the 5-min OTP window (then 423 `login_otp_locked`); a second failure-only cap of 25 misses per client IP (then 429) survives email rotation. A resend mints a fresh code and resets the email budget only. Expired codes and successes spend neither budget. A backstop per-OTP cap of `OTP_MAX_ATTEMPTS` (default 5) wrong guesses invalidates the code (`400 otp_max_attempts`) on top of the per-email/per-IP caps; login OTP keeps its existing caps as the primary gate.
- OTP brute-force resistance (per-OTP cap): generic `verify_otp` (claim, recovery, login) persists a `failed_attempts` counter on `otp_codes` and invalidates the code (`consumed_at = now`) after `OTP_MAX_ATTEMPTS` (default 5, configurable) wrong guesses, raising `400 otp_max_attempts`. The read uses `with_for_update()` to avoid lost updates. Expired or missing codes do not increment; a successful verification consumes the code as before. The cap is a backstop — login OTP keeps its per-email (5) and per-IP (25) caps as the primary gate.
- Forgot-password (ADR-052, supersedes D51's OTP-only deferral): mandatory 4-step — email → security question (Argon2id-hashed answer, 3-attempt cap then lock) → OTP via `OtpPurpose.FORGET_PASSWORD` → new password. Turnstile on step 1 was deferred in ADR-052; it is now implemented as key-gated siteverify (ADR-053).
- Recovery-flow hardening (ADR-056):
  - **Step 1 does not leak account existence.** Unknown emails receive a *deterministic* decoy question (HMAC of the normalized email over `SECURITY_QUESTION_POOL`) and `set: true`, so a given address always returns the same question and the response shape matches the known-email case. This mitigates enumeration rather than eliminating it — the decoy text differs from a real question. Emailing the question instead of returning it would close the gap; deferred.
  - **Steps 3–4 are gated by a signed grant.** Step 2 returns a 5-minute `type="recovery"` JWT. `forget_password` OTP issuance requires it; otherwise `400 invalid_credentials` with a generic message. The grant is rejected by the access-token dependency, so it cannot be replayed for API access.
  - **Only the answer is hashed.** `users.security_question_hash` is readable plaintext under a legacy column name, because step 1 must display the question. The question is non-secret by design (drawn from a small preset pool); the answer is the secret.
- **Super Admin break-glass recovery code (added 2026-11):** Super Admin accounts do not capture a security question. Instead they may set a single-use, Argon2id-hashed recovery code via `POST /auth/recovery-code` (password-verified). Forgot-password step 1 reports `recovery_code_mode: true` for such accounts and step 2 verifies the code. The code is consumed on successful recovery (`recovery_code_used_at` is stamped) and the recovery grant (`type="recovery"` JWT) carries a `jti` so a consumed OTP invalidates the grant for further OTP minting. `POST /auth/reset-password` is rate-limited at 10 requests / 300 s by email. Security notification emails are dispatched (best-effort, last step) on both self-service and admin-initiated resets.
- Role-based access: `Depends(require_role(Role.admin))` in FastAPI

### Role Hierarchy

| Role          | Access                                                      |
| ------------- | ----------------------------------------------------------- |
| `super_admin` | All admin access + platform/system-level management         |
| `admin`       | System settings, backup, analytics, users, and the `/admin/*` CRUD trees. Not a wildcard — `require_role` matches the exact role, and `super_admin` is the only superset (`api/deps.py`) |
| `professor`   | `/professor/*` — assigned courses, sessions, attendance, reports |
| `student`     | `/student/*` — own scan, history, schedule, excuse requests |

---

## Password & Account Security

| Control                | Implementation                        |
| ---------------------- | ------------------------------------- |
| Hashing                | Argon2id (memory=64MB, time=3, parallelism=4) |
| Lockout                | 5 failed attempts → escalating lockout (1/5/15/30/60/120 min by consecutive lockout count); escalation persists indefinitely and resets on successful login or password reset; the maximum level promotes to a permanent lock that only an admin can release (with reason, audited). The login per-email rate limiter (20 req/60s) refunds its hit on an already-locked account (`rate_limit._limiter.release`) so the escalated duration stays observable before the lock expires |
| MFA                    | TOTP (RFC 6238) via authenticator app; user-revocable via `POST /auth/mfa/disable` (password-verified), which also clears the TOTP secret and invalidates every unconsumed backup code |
| Password policy        | Min 8 chars, mixed case + number + symbol (wireframes.md:1903) |
| `must_change_password` | Set by admin **account creation and admin reset only**. There is no first-login trigger |
| Security question      | Answer Argon2id-hashed; question stored readable (see ADR-056). A plain admin's first login with a temporary password captures it; students, professors, and super-admins are unaffected |

Disabling MFA requires the current password, not a fresh TOTP code: reaching the
route at all required completing the MFA challenge at login, so the bearer token
in hand is already proof of the second factor.

**What disabling does not do:** it cannot retire one device selectively. Tokens
are stateless JWTs, and the only revocation lever is a coarse per-account
`users.token_version` bump checked by both the access-token dependency and the
refresh exchange. `POST /auth/mfa/disable` bumps it, revoking every previously
issued pair, and returns a replacement pair at the new version for the
password-verified acting client. Finer-grained per-session revocation would
need a session table; not built.

### Session and token lifecycle (current)

- Access tokens expire after 15 minutes; refresh tokens after 7 days. The client transparently refreshes on 401 and retries once; concurrent 401s share a single in-flight refresh.
- Idle timeout is backend-owned and role-based (student 45 min, professor 30 min, admin 15 min by default), exposed via `GET /auth/session-policy`. Server-side idle enforcement rejects requests whose `last_activity_at` exceeds the configured window.
- Logout and security-sensitive changes increment `token_version`, invalidating all outstanding JWTs. `POST /auth/logout` revokes server-side.
- Password writes and MFA disable revoke **and replace**: `/auth/change-password`, password-reset endpoints, and `/auth/mfa/disable` return a replacement pair minted at the new `token_version` (reset routes return an MFA challenge instead for MFA-enabled accounts), so the acting client survives its credential/security change while every other session is invalidated (issues #510 and #528).
- Cross-tab logout redirects to login with `?reason=signed_out_elsewhere` and shows a notice; idle timeout and same-tab session expiry redirect to `?reason=idle` / `?reason=session_expired` respectively.
- Tokens are stored in `localStorage` (XSS exposure). See the idle-session implementation plan for the proposed hardening.

---

## Session & Token Lifecycle

- Access tokens expire after 15 minutes; refresh tokens after 7 days (absolute ceiling, never extended by activity).
- Idle timeout is backend-owned and role-based (student 45 min, professor 30 min, admin 15 min by default), exposed via `GET /auth/session-policy`; the frontend mirrors it for the warning modal and countdown, with `PUBLIC_IDLE_*` as early-load fallbacks.
- Server-side idle enforcement rejects requests whose `last_activity_at` is older than the configured window; `last_activity_at` is updated at most once per minute per account.
- Logout and security-sensitive changes (password change/reset, MFA disable, admin deactivation, lockout actions) increment `token_version`, invalidating all outstanding JWTs. Password change/reset and MFA disable return a replacement pair to the acting client at the new version, so that session continues while other devices are revoked. The version bump is committed before the response is sent (`_get_db` is function-scoped), so the replacement pair is accepted by the client's immediate follow-up request — see ADR-098 for the ordering hazard this closes.
- Logout is best-effort server-side: the client refreshes the access token first if needed so revocation still succeeds after expiry.
- Expiry always resolves to the login page with a reason parameter: idle timeout → `?reason=idle`, an unrecoverable refresh (expired/revoked refresh token) → `?reason=session_expired`, a sign-out in another tab → `?reason=signed_out_elsewhere`. A rejected refresh also clears tokens and notifies the auth store, which performs the same-tab redirect; 401 responses never carry `WWW-Authenticate`, so the browser's native auth dialog cannot appear.
- There is no cross-device session list; revocation is coarse (all sessions for the account).

---

## Frontend Route Protection and HTTP Headers

**The shell is not the page.** SvelteKit renders the layout chrome (brand, nav
labels, "Checking your session…") on the server, but each portal layout renders
its page children only after `restoreSession()` resolves a role. Because JWTs
live in `localStorage`, the SSR server has no credential to evaluate: a direct
`curl /admin` returns HTTP 200 with the shell and **no page data**, while every
protected API call returns 401/403. This is expected behavior, not an
authorization gap. A real server-side redirect requires the Phase 10
HttpOnly-cookie migration (D51); a client-set "session hint" cookie would be
forgeable and is deliberately not used.

The HTTP layer carries the protections that do not depend on the auth model
(ADR-097):

| Header | Value | Layer |
| --- | --- | --- |
| `Content-Security-Policy` | nonce-based policy (`csp` in `vite.config.ts`) | SvelteKit SSR |
| `X-Content-Type-Options` | `nosniff` | SvelteKit + Vercel + API |
| `X-Frame-Options` | `DENY` | SvelteKit + Vercel |
| `Referrer-Policy` | `strict-origin-when-cross-origin` (frontend), `no-referrer` (API) | SvelteKit + Vercel + API |
| `Permissions-Policy` | camera/geolocation self, microphone/payment/usb off | SvelteKit + Vercel |
| `Cross-Origin-Opener-Policy` | `same-origin` | SvelteKit + Vercel |
| `X-DNS-Prefetch-Control` | `off` | SvelteKit + Vercel |
| `X-Robots-Tag` | `noindex, nofollow` on `/admin`, `/professor`, `/student`, `/auth` | SvelteKit + Vercel |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | SvelteKit (HTTPS prod) + Vercel + API (non-debug) |
| `Cache-Control` | `no-store` on `/api` | API |

CSP sources are limited to the app origin, the `PUBLIC_API_URL` origin read at
build time, Google Fonts, Cloudflare Turnstile, OpenStreetMap tiles, and Photon,
plus `data:`/`blob:` for locally generated images and workers.
MediaPipe needs `wasm-unsafe-eval`; Leaflet's CSS and marker images are bundled
locally rather than loaded from `unpkg`. `style-src` keeps `'unsafe-inline'`
because Leaflet and the QR/liveness libraries write runtime styles; scripts
remain nonce-gated.
The Vite HMR websocket and localhost API fallback are added only to development
builds. HSTS is emitted when the request is HTTPS directly or through a
TLS-terminating proxy (`X-Forwarded-Proto: https`) in a production build. The
Google Fonts stylesheet no longer uses an inline `onload` handler because CSP
cannot nonce event attributes. `frontend/vercel.json` repeats the static-safe
subset for assets that bypass `hooks.server.ts`.

`PUBLIC_API_URL` is inlined when the frontend is built, so a deployment with a
separate API origin must set it in the build environment; an empty value leaves
the browser talking to `'self'` (the demo `vite preview` proxy), which is why
the demo image is built without it.

Interactive API docs (`/docs`, `/redoc`, `/openapi.json`) are exposed only when
`DEBUG=true`; production builds return 404 for all three. `robots.txt` disallows
the portal, auth, and API prefixes, and the student scan page removes the
session code from the address bar after successful verification so it cannot
leak through history or a cross-origin `Referer`.

The demo compose stack serves a production build (`vite preview`) rather than
`vite dev`, so a public tunnel cannot retrieve raw source files or stack traces.

---

## Biometric Security

### Face Embedding Encryption (D28/T9, ADR-101, ADR-104)

> **Status: implemented (2026-12-17; keyring/rotation ADR-104 added
> 2026-12-18).** Enrollment generates a real 512-d
> embedding from the admin-uploaded photos using MobileFaceNet ONNX (`w600k_mbf`)
> when the model is available (serialized as a `FACEEMB1` binary blob via
> `shared/face_embeddings.serialize_embedding`); otherwise it falls back to a
> landmark-based vector. Every new write wraps that plaintext in an
> AES-256-GCM `FACEENC1` envelope (`shared/face_embedding_crypto.py`): 1-byte
> envelope version, 4-byte key version, 12-byte random nonce per write, and
> 16-byte GCM tag; the envelope header plus the student row id is associated
> data, so a ciphertext moved to another student's row fails authentication.
>
> **Key and failure handling:** the legacy `FACE_EMBEDDING_ENCRYPTION_KEY` is
> a base64-encoded 32-byte key, separate from `BACKUP_ENCRYPTION_KEY`.
> `FACE_EMBEDDING_ENCRYPTION_KEYS` optionally provides a versioned JSON keyring
> and is authoritative when non-empty; its active version must be present. Key
> material values use `SecretStr` and validation errors redact submitted
> inputs. A usable single key or keyring is required when `DEBUG=false`. Missing
> keys for stored versions, tampered/truncated ciphertext, unsupported envelope
> versions, and unknown stored formats are logged as operational errors and
> returned as 503 `face_embedding_unavailable`; the stored bytes are never
> overwritten and the student is never told to re-enroll. Scan decryption runs
> before the durable attempt counter, so such an outage does not consume an
> attempt.
>
> **Legacy compatibility and rotation:** pre-encryption `FACEEMB1` rows remain
> readable only when a usable key is configured. The idempotent batched
> backfill CLI (`features.face_enrollment.backfill_cli`) encrypts them and
> verifies zero plaintext rows remain. The rotation CLI
> (`features.face_enrollment.rotation_cli`) rewraps old key versions in bounded,
> compare-and-swap batches, authenticates every row, and preserves
> `face_embedding_version`; retain old keys for backup restores. The audit-trail
> exclusion in `_face_snapshot` holds regardless.
>
> Scan verification generates the live embedding server-side from the
> submitted image and computes `cosine_similarity(stored_embedding,
> live_embedding)` (`attendance/service.py::submit_scan`), applying
> `FACE_MATCH_THRESHOLD` (0.70) / `FACE_REVIEW_BAND_LOW` (0.65). Provenance
> remains client-asserted because the image is client-supplied.
```
Server:
  3 photos → MobileFaceNet ONNX (512-d) → serialized FACEEMB1 blob
  → AES-256-GCM envelope (FACEENC1, fresh nonce, key version, student-id AAD)
  → Store BYTEA in students.face_embedding
```
```
Client:
  Pull server-decrypted FACEEMB1 blob on login (version-gated, over TLS)
  → Encrypt with a device-generated WebCrypto key
  → Cache ciphertext in IndexedDB
  → Not used for face comparison
```

The cached copy is not used for comparison — there is no offline local compare.
Comparison happens server-side on submit (and on sync for queued scans) against
the stored `students.face_embedding`. See *Client-Asserted Biometrics*.

**Thresholds** (applied to the server-computed similarity between the enrolled
and live embeddings):

- ≥ 0.70: Pass
- 0.65–0.70: Review flag → routed to liveness review queue
- < 0.65: Fail

### Liveness Protocol (D31)

Fixed sequence: **blink → turn left → center → turn right → center**. The
evidence contract carries the three core signals — blink, turn left, turn right;
the center prompts are client-side guidance between turns.

| Check      | Client-side method                     | Evidence submitted   | Server-side check |
| ---------- | -------------------------------------- | -------------------- | ----------------- |
| Blink      | EAR (Eye Aspect Ratio) per frame       | `ear_samples` array  | mean within `EAR_MEAN_MIN..EAR_MEAN_MAX` (0.05..0.5), ≥ 1 sample |
| Turn left  | PnP head pose yaw < -15°               | `pnp_evidence` (incl. `peak_left_yaw`) | `head_turn_left` true, `pnp_evidence` non-empty; `peak_left_yaw <= -15` when supplied |
| Turn right | PnP head pose yaw > +15°               | `pnp_evidence` (incl. `peak_right_yaw`) | `head_turn_right` true, `pnp_evidence` non-empty; `peak_right_yaw >= 15` when supplied |
| Multi-face | MediaPipe `numFaces=2`                 | `face_count`         | `face_count == 1` |

The thresholds in the left column are what the *client* is expected to apply; the
right column is all the server enforces. An earlier version of this table claimed
"EAR < 0.25 for >= 3 frames" as a server-side rule, which the code has never
enforced — see *Client-Asserted Biometrics* below.

All processing client-side (MediaPipe FaceLandmarker WASM). Only scores/evidence
sync to server for audit. Server re-validates evidence plausibility.

### Identity Resolution (ADR-083)

Student attendance endpoints resolve the student from the bearer token
(`users.id → students.user_id`), never from `payload.student_number`. The
submitted number is compared case-insensitively to the resolved row; a mismatch
is `403 student_number_mismatch` and no attendance row is written. The
student-ID QR scan is not part of the flow — the only QR step reads the session
code. Regression guards: `test_routes_http.py` (precheck/scan as another
student) and `test_scan_validation.py` (service-level mismatch).

### Client-Asserted Biometrics

"Re-validates evidence plausibility" above is the whole of it, and it is worth
being precise about what that means, because the threat table (T1, T4) reads as
though the server verifies biometrics. It does not.

| Input | Who computes it | What the server checks |
| --- | --- | --- |
| `liveness_evidence` | client (MediaPipe WASM) | three booleans true; `ear_samples` non-empty; their **mean** within `EAR_MEAN_MIN..EAR_MEAN_MAX` (0.05..0.5); `pnp_evidence` non-empty; `face_count == 1`; yaw peaks validated when supplied (`peak_left_yaw <= -15`, `peak_right_yaw >= 15`) |
| `live_face_image` / `live_face_embedding` | server (MobileFaceNet, with landmark fallback) | live embedding generated server-side and compared via cosine similarity against the enrolled embedding; score must be ≥ `face_review_band_low` (0.65) |
The liveness evidence remains client-asserted, and the live embedding is now
generated server-side from the submitted image, so the server performs a real
comparison against the enrolled template instead of trusting a submitted score.
Provenance (that the embedding came from the frames that passed liveness) is not
cryptographically bound. Two specifics worth stating plainly:
- `EAR_SAMPLES_MIN_COUNT` is **1**, so the fixed challenge is satisfiable
  with a single asserted sample per position.
- A client can still forge both fields; the server validates plausibility and
  performs the comparison, but cannot observe the user. This remains an
  integrity signal recorded in the trail, not an access control against a
  modified client (ADR-068).

Face enrollment now validates uploads through `shared/face_quality.py` and raises
`invalid_image`, `no_face_detected`, `multiple_faces`, and `quality_too_low` as
documented. The stored vector is a real 512-d embedding generated server-side
(MobileFaceNet ONNX, landmark fallback) and encrypted at rest with AES-256-GCM
(ADR-101).

**What this does and does not protect.** The server-enforced parts of the scan —
session code, authenticated identity + student-ID confirmation, GPS geofence —
are what make T3, T5 and T8 accurate: those inputs are re-validated on sync.
Liveness and the server-computed face score stop an honest client from being tricked
with a photo or coerced into a lazy blink. They are an integrity signal recorded
in the trail, **not an access control** against a modified client. Recorded as
an accepted MVP gap in ADR-068 rather than left as an apparent oversight;
treating `face_match_score` as proof that the captured frame is a live person is
the mistake that section exists to prevent.

One consequence worth stating for anyone reasoning about the scan pipeline: the
geofence check (`outside_geofence`) is the only *biometric-adjacent* step that can
be bypassed by not participating in it, because `BENCHMARK_MODE` skips it
alongside the liveness check. That is deliberate for load runs and off by default,
but it means a benchmark deployment has no geofence enforcement at all — not a
weakened one, none.

---

## Rate Limits

`shared/rate_limit.py` is a fixed-window limiter keyed on `request.url.path` plus either the
client IP or the normalized email in the JSON body. Exhausting a window raises 429
`rate_limited`. The client IP resolves through `client_ip()`: the direct peer by
default, or the leftmost `X-Forwarded-For` entry — but only when the peer itself
is inside the configured `TRUSTED_PROXY_CIDRS`, otherwise any client could pick
its own bucket. With that setting empty (the default), a deployment behind a
proxy rates IP-keyed buckets by the proxy's address.

| Route | Key | Limit | Window | Note |
| --- | --- | --- | --- | --- |
| `POST /auth/otp/request` | email | 5 | 60s | OTP send |
| `POST /auth/otp/verify` | email | 5 | 300s | Deliberately the longest window: verification is the brute-forceable step |
| `POST /auth/forgot-password` | email | 5 | 60s | |
| `POST /auth/forgot-password/verify` | email | 5 | 300s | Answer brute-force |
| `POST /auth/login` | **ip + email** | 20 + 5 | 60s | Two limiters on one route: 20/IP alongside the email-keyed 5 |
| `POST /auth/login/verify` | ip | 20 | 60s | Flood gate only — counts successes too. The attempt caps live in the service, failure-only: 3/email/300s (423) + 15/IP/300s (429, survives email rotation) |
| `POST /auth/login/resend` | ip | 5 | 60s | Same keying note; each resend burns the previous code and resets the email's wrong-code budget (not the IP one) |
| `POST /admin/analytics/refresh-risk` | ip | 1 | 60s | Manual trigger, per-IP |
| `POST /student/sessions/verify-code` | ip | 10 | 60s | T7 — brute-force guard on the only unauthenticated-code probe (closes #191) |
| `POST /student/attendance/scan` | ip | 30 | 60s | `SCAN_RATE_LIMIT_MAX_CALLS` / `_WINDOW_SECONDS`; skipped under `BENCHMARK_MODE` |

One endpoint is conspicuously absent, and it is not an oversight worth assuming:

- **`POST /auth/refresh`** — token rotation has no limiter. Rotation is authenticated by the
  refresh token itself, which is high-entropy and already rate-limits its own usefulness (a stolen
  token is usable until it expires or the account's `token_version` is bumped, per T6/D32); a limiter would primarily blunt the legitimate
  case of a client retrying with an expired token.

The other one that used to be missing is now throttled:

- **`POST /student/sessions/verify-code`** — limited per IP at 10 attempts/min
  (`VERIFY_CODE_RATE_LIMIT_MAX_CALLS=10`, `..._WINDOW_SECONDS=60`,
  `student/constants.py`). This closes the T7 gap: a code is still 8 base62 chars
  (~2.2 × 10¹⁴ possibilities, which is why T7 stayed Medium rather than High), and now an
  automated probe is additionally throttled.

> **Captcha.** `POST /auth/login` and `POST /auth/forgot-password` (step 1) call
> `verify_turnstile_token(...)`. Enforcement is key-gated (ADR-053): with
> `TURNSTILE_SECRET_KEY` set, a missing or invalid token is `400 invalid_captcha`;
> while it is empty the check passes through. See `production-checklist.md` §3
> for enabling it.

> **HMAC secret.** `_resolve_hmac_secret` prefers `HMAC_SECRET_KEY` and falls back to
> `JWT_SECRET`, raising if neither is set — so code generation works on a deployment configured
> only for JWTs.

> **Recovery lockout.** Too many wrong security answers returns 423 `recovery_locked`
> (`RecoveryLockedException`), distinct from the 423 `account_locked`
> (`AccountLockedException`) that failed logins raise.

---

## Evidence Bundle Immutability

Excuse evidence attachments (photos, documents) are:

1. Uploaded to S3-compatible storage (Supabase Storage / R2 / S3)
2. Stored with content-addressable key (SHA-256 of file)
3. DB stores URL reference only — no re-upload, no overwrite
4. Same storage backend as backups (`ATTACHMENTS_STORAGE_TYPE`)

---

## Audit Log Coverage

All sensitive operations are logged in the audit trail:

| Action                                           | Logged | Trail row                                        |
| ------------------------------------------------ | ------ | ------------------------------------------------ |
| Roster creation (student / professor)            | Yes    | `create` on `student` / `professor`              |
| Student enrollment/unenrollment                  | Yes    | `enroll` / `unenroll` on `enrollment`           |
| Professor assignment changes                     | Yes    | `assign` / `reassign` / `reopen` / `unassign` on `course_professor` |
| Excuse create/approve/revoke                     | Yes    | `create` / `approve` / `reject` / `revoke` on `excuse`, plus the `attendance_records` each one restatus |
| Session open/close                               | Yes    | `open` / `close` on `session`                   |
| Face enrollment/re-enrollment/revoke             | Yes    | `update` for enroll/re-enroll and `revoke` for `DELETE /admin/face-enrollment/{student_id}`, both on `face_enrollment`; the embedding blob itself is never copied into the audit row |
| Backup create/restore                            | Yes    | `create` on `backup` for completed and failed runs (failed row + audit row commit independently so rollback cannot erase them; manual failures carry the requesting admin as `performed_by`, scheduled failures leave it null). **Restore is not implemented** — only download |
| Academic structure changes (program/year/course) | Yes    | `create` / `update` / `archive` / `delete`      |
| Schedule component changes                        | Yes    | `create` / `update` / `archive` on `offering_component` |
| System settings changes                          | Yes    | `update` on `app_setting`, with the previous value |
| Admin account creation                           | Yes    | `create` on `user`, with the role granted       |
| Account lockout/unlock                           | Yes    | `lock` / `unlock` on `user`; a successful login or password reset also audits `unlock`. Admin action on `/admin/users` → Lockout: release audits `unlock`, while reset counter / grant override / revoke override audit `update` — each carries a required reason (3–500 chars) in the audit `new_value` |
| Failed login attempts                            | Yes    | `login_failed` on `user`, `performed_by` null    |
| Password reset                                   | Yes    | `password_reset` on `user`, self-service (`performed_by` = the account) or admin-initiated (`performed_by` = the admin) |
| MFA disable                                      | Yes    | `update` on `user` (`mfa_enabled` only)          |
| Liveness review resolve                          | Yes    | `approve` / `reject` on `attendance_record`     |

An admin-initiated reset (`POST /admin/{users,students,professors}/{id}/reset-password`)
issues a temporary password, returns it once, forces `must_change_password`, and
clears the lockout — the counter, `is_locked` and `locked_at` — because an admin
rescuing a locked-out account would otherwise hand over a password that still
could not be used. It deliberately does **not** clear MFA: that would remove a
second factor as a side effect of a password reset, and `POST /auth/mfa/disable`
is the path for that, password-verified. None of these snapshots carries the
password, the hash or the TOTP secret — `_account_snapshot` omits all three by
design, and the audit assertions pin that.

Read the trail through `GET /admin/audit-logs` (admin-only, filterable by
`entity_type` / `action` / `performed_by` / `actor` / date range, sortable by
time / actor / action).
`GET /admin/system/academic-structure` reads the same table scoped to the
structural entity types.

Each row carries the stored evidence (`action`, `entity_type`, `entity_id`,
`old_value`, `new_value`, `performed_by`, `performed_at`) **and** a derived
reading of it — the actor's name and role, the subject's name, a one-line
summary and a field-level change (ADR-088). The derived names are read out
of the audit snapshot first, so they survive the record's deletion; a plain
admin sees them too, which a client-side lookup could not manage because
`GET /admin/users` is accessible to `admin` (and `super_admin`); admins cannot see or
manage super_admin accounts, view other admin accounts with `email`/name omitted, and
can fully manage professor/student accounts. Restricted-target mutations return 403
`insufficient_permissions`.

One row above is marked unimplemented because the surface does not exist yet:
there is no admin account unlock route. See ADR-064.

Admin password reset **is** implemented, at `POST /admin/{users,students,professors}/{id}/reset-password`.
All three routes resolve to the same `AuthService.admin_reset_password`; the student and
professor routers look their roster row up to a `users.id` first (409 `*_account_unlinked`
when there is none), then call it. It clears `failed_login_attempts`/`is_locked`/`locked_at`
as well as the password, and records `performed_by` — but it does not touch MFA, which is
`disable_mfa`'s job and is password-verified.

---

## Non-Goals

These are **explicitly out of scope** for this system:

| Non-Goal                                    | Rationale                                                                                                              |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **PAD CNN** (Presentation Attack Detection) | Class-level face anti-spoofing not required for MVP. Liveness challenge is sufficient per instructor guidance.         |
| **Sibling confusion resolution**            | Acknowledged as known limitation (D31). Instructor accepted; treated as future assignment.                             |
| **Security-disabled sessions**              | NEVER implement "mark all present" or sessions with security bypass (D25). Cancelled class = no session or Excuse All. |
| **Remote/online relaxation of liveness**    | Remote classes may use larger geofence, but liveness remains mandatory (D26).                                          |

---

## Decision ID Reference

| Decision | Security Relevance                                  |
| -------- | --------------------------------------------------- |
| D12      | Session duration expiry — scan window boundaries    |
| D16      | Offline `scanned_at` validation — anti-backdate     |
| D17      | Classroom override — geofence source selection      |
| D18      | Session code derivation — HMAC-SHA256 over `session_id`, 8 base62 chars; QR payload is versioned (`v: 1`) but unsigned |
| D25      | Never security-disabled sessions                    |
| D26      | Liveness mandatory even for remote classes          |
| D27      | Scan flow (amended by ADR-083 — typed ID confirmation, no student-ID QR) |
| D28      | Face embedding encryption at rest (ADR-101)         |
| D29      | Embedding pull-on-login (version-gated)             |
| D30      | Offline verification decision — embedding comparison runs on sync (server-side) |
| D31      | Liveness protocol (fixed sequence, EAR + PnP)       |
| D32      | Profile read-only (identity admin-managed)          |
| D39      | Backup encryption (AES-256-GCM)                     |

## Remote sessions (D96)

Remote/online sessions are an explicit, auditable mode (`sessions.is_remote`). A remote session skips the geofence and does not require classroom coordinates, even for labs. The flag is recorded and reportable, so the anti-spoofing posture (T3/T5) stays visible rather than being silently weakened by null coordinates.

An in-person session with no known classroom uses the separate `sessions.geofence_enabled` flag (default `true`): when `false`, the geofence is skipped and no classroom identity is stored, while `is_remote` remains `false`. This keeps "remote/online" and "no known classroom" distinguishable in the audit trail.
