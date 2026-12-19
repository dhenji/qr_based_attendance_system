# QR-Based Attendance System

A QR-code based, offline-capable attendance system with anti-spoofing. Students sign in to their own account, enter the session code shown by the professor, and confirm their student ID; the system verifies location and liveness, records who is present, who is absent, and generates reports. Student identity is always derived from the authenticated account — the attendance flow does not scan a student-ID QR code.

Built for **Software Engineering 1**. Full proposal: [`docs/proposals/proposal.md`](docs/proposals/proposal.md).

## Problem

- Manual calling of names wastes 5–10 minutes of class time
- Students can fraudulently sign for absent classmates
- Campus internet is not always reliable
- Paper records are easily lost

## Solution

A web application that:

- Derives the student from their signed-in account, with a student-ID confirmation gate
- Uses a session code (shown by the professor) + GPS location to prevent cheating
- Grades face-liveness evidence before recording attendance
- Works without internet by saving attendance locally and uploading later
- Automatically updates student year levels and sections each school year

## Security & Anti-Spoofing

The attendance flow applies these layers in order. D27's original step 2
(student-ID QR) is now a typed/prefilled confirmation gate — see
[ADR-083](docs/project/decision-log.md).

`authenticated identity → session entry → student-ID confirmation → GPS geofence → face liveness → face match → uniqueness/enrollment check`

Identity is resolved from the bearer token, never from the request body. A body
naming a different student is rejected with `403 student_number_mismatch` and
writes no attendance row. Any single failure rejects the record with one of the
canonical D15 rejection reasons: `duplicate_scan`, `outside_geofence`,
`liveness_failed`, `face_mismatch`, `not_enrolled`, `session_expired`,
`session_not_started`, `stub_embedding`. The student scan page maps each code
(and client-side GPS failures) to a specific, actionable message via
`frontend/src/lib/features/liveness/errors.ts` (`toScanMessage`); a scan whose
`status` is `rejected` shows that it was submitted outside the permitted time
window. On the Session Confirmation step, status messages (`scanError` and the
missing-ID footnote) render below the Confirm/Cancel button row, and error
messages are styled as alert banners. The `session_not_started` copy now points
to the scheduled start time rather than a manual professor action. Pydantic 422
validation failures (e.g. GPS accuracy out of range or zero, missing face frame) are now
surfaced with their specific field detail, translated into student-friendly copy
(ear-sample range, low GPS accuracy, missing face image) instead of a single
generic message; GPS accuracy is clamped to the backend cap (100000 m) and the
scan page refuses to submit when no face frame was captured. The scan page also
fail-fast rejects GPS fixes above the configured hard floor
(`VerifyGeofence.gps_hard_floor_meters`, default 1000 m, exposed during session
verification) before submit/queueing, showing the `gps_accuracy_too_low` copy; a
non-positive configured value disables the client fail-fast. The classroom map
picker surfaces location errors via `toMapPickerMessage`
(`MAP_PICKER_ERROR_MESSAGES`) in the same module, with the early "Map is still
loading" path kept as a literal string.

**Review-band face matches** (`review_low <= score < threshold`) store their
computed status (`present`/`late`) as `validation_status` — not `pending`. The
computed value is kept in `original_status` so an administrator can restore it
via `PATCH /admin/attendance/liveness-review/{record_id}/resolve`. The review queue keys on the
`evidence.review` flag (not `validation_status`), so a record whose match score
is in the band reads as `present`/`late` everywhere (student history, professor
active session, and admin queue alike). The same flag is set for
geofence-ambiguous scans (measured position outside the radius but within the
reported GPS uncertainty, capped at the configured uncertainty cap, default 50 m, now
propagated through `VerifyGeofence.uncertainty_cap_meters` during session
verification), which are accepted but routed to
review instead of rejected outright. The same verification response now also
carries `gps_hard_floor_meters` (default 1000 m) and
`gps_review_accuracy_threshold` (default 100 m), so client gating and accuracy
status/review messaging follow backend configuration instead of hard-coded
constants. Flagged evidence now records
`review_reason` (`face_review_band` and/or `geofence_uncertainty`) and, for
geofence-flagged rows, a `geofence` context object (distance, radius,
accuracy, uncertainty, classroom coordinates) so the admin review queue can
show why a row was flagged. The admin review page confirms each decision in
a dialog and is guarded against stale reloads.

**Offline sync replays**: a queued scan submitted after its session has closed
is still accepted when it carries an `X-Idempotency-Key` — the scan endpoint
bypasses the expiry guard for idempotent replays. The record's server-decided
status (`present`/`late`) is then visible on the professor's projector page.
Queued scan payloads are AES-256-GCM encrypted at rest in IndexedDB
(`{ v: 1, iv, ciphertext }`, fresh 12-byte IV per write, row id+type AAD;
T13/ADR-102) under the existing non-extractable device key; only retry/display
metadata stays plaintext, and legacy plaintext rows migrate on decode/update.

**Professor active session status tiles**: unscanned students read as `pending`
while the session is `scheduled`/`active`, and flip to `absent` once the
session is `closed`. Scanned students keep their server-decided status.

| #   | Layer                   | What It Prevents                               | CS Concept                                   |
| --- | ----------------------- | ---------------------------------------------- | -------------------------------------------- |
| 1   | Authenticated Identity  | Impersonation / forged client identifiers      | JWT → `users.id` → `students.user_id`        |
| 2   | Session Entry (code/QR) | Outsiders submitting attendance                | HMAC-derived session code + expiry           |
| 3   | Student-ID Confirmation | Wrong account / mistyped roster number         | Case-insensitive precheck + 403 mismatch     |
| 4   | GPS Geofencing          | Remote/fake submissions                        | Haversine Algorithm                          |
| 5   | Face Liveness           | Casual photo/replay attempts (client-asserted) | Blink/turn challenge; server-graded evidence |
| 6   | Uniqueness + Enrollment | Same ID used twice / non-enrolled students     | DB Constraint + FK Check                     |

> **Biometrics (current state):** face enrollment is required to scan, and the
> server generates the live embedding from the submitted image and compares it
> to the enrolled embedding via cosine similarity
> (`FACE_MATCH_THRESHOLD` 0.70, review band 0.65–0.70). Liveness evidence
> remains client-asserted (MediaPipe WASM), so provenance is not
> cryptographically bound — see the
> [security model](docs/architecture/security-model.md) and ADR-068. Face
> enrollment runs six biometric quality gates
> (brightness 40–220, face size ≥15% of frame, single face, centering ≤30% offset,
> sharpness/Laplacian variance ≥50, eyes open EAR ≥0.2) via
> `shared/face_quality.py` using MediaPipe FaceLandmarker before encrypting and
> storing the embedding. Stored face embeddings are AES-256-GCM encrypted at
> rest (`FACEENC1` envelope, D28/T9); a usable face-embedding key or keyring
> is required when `DEBUG=false`. Legacy plaintext rows are converted by the
> backfill CLI, and older encrypted rows can be rewrapped with the rotation CLI
> (run from `backend/` with `PYTHONPATH=src`; see
> [Runbook 8](docs/operations/runbooks.md#runbook-8-backfill-face-embedding-encryption)
> and [Runbook 9](docs/operations/runbooks.md#runbook-9-rotate-face-embedding-keys)).
> Missing key material or key versions and unreadable envelopes return 503
> `face_embedding_unavailable` without overwriting stored data. The backend
> enforces gates authoritatively; the
> admin camera UI provides live guidance and retakes. The admin modal opens a
> confirmation overlay ("Confirm face enrollment upload" / "Remove face enrollment?")
> before committing, and the live-capture flow reviews each photo ("Use Photo" /
> "Retake Photo", with an "Automatically capture when aligned" toggle) before
> advancing to the next angle. Every attendance
> submission follows the canonical **5-step scan flow (D27)**:
> `session entry (code/QR) → student-ID confirmation → GPS geofence → face liveness + match → uniqueness/enrollment check`.
> Any single failure rejects the record with one of the canonical D15 rejection
> reasons: `duplicate_scan`, `outside_geofence`, `liveness_failed`, `face_mismatch`,
> `face_not_enrolled`, `not_enrolled`, `session_expired`, `session_not_started`,
> `stub_embedding`.
>
> The student scan page maps each rejection code (and client-side GPS failures)
> to a specific, actionable message via
> `frontend/src/lib/features/liveness/errors.ts` (`toScanMessage`); a scan whose
> `status` is `rejected` shows that it was submitted outside the permitted time
> window.

> **Per-student attempt limit:** each session carries an `attendance_attempt_limit`
> (default from `DEFAULT_ATTENDANCE_ATTEMPT_LIMIT`, 0 = unlimited). Every scan
> attempt — including face-mismatch, liveness, and geofence failures — increments a
> durable counter; once the cap is reached the scan is rejected with
> `409 attendance_attempt_limit_reached`. Remaining attempts are authoritative
> machine-readable metadata, not message text (ADR-092): scan responses carry
> `attendance_attempt_limit`/`attempts_used`/`attempts_remaining`, consuming
> errors carry the same via `detail.details` with `attempt_consumed: true`, and
> `verify_code` reports the caller's attempt state on both its 200 and its
> exhaustion 409 (`attempt_consumed: false` — it only reads the counter). The
> legacy `(N attempts remaining)` message suffix is a transition fallback only.
> The admin default is configurable via `PATCH /admin/system/settings`.

| #   | Layer                   | What It Prevents                                                   | CS Concept                                  |
| --- | ----------------------- | ------------------------------------------------------------------ | ------------------------------------------- |
| 1   | Session Entry (code/QR) | Outsiders submitting attendance                                    | HMAC-SHA256                                 |
| 2   | Student-ID Confirmation | Wrong identity / unattended devices                                | Prefilled number vs signed-in account       |
| 3   | GPS Geofencing          | Remote/fake submissions                                            | Haversine Algorithm                         |
| 4   | Face Liveness + Match   | Photos, replay & distortion tricks; requires prior face enrollment | Blink/turn challenge + embedding similarity |
| 5   | Uniqueness + Enrollment | Same ID used twice / non-enrolled students                         | DB Constraint + FK Check                    |

## Authentication & Sessions

- Short-lived JWT access tokens (15 min) with 7-day refresh tokens; the client transparently refreshes on 401 and retries once.
- Concurrent 401 responses share a single in-flight refresh to avoid spurious failures; a browser refresh re-validates via `/auth/me`.
- Idle session policy is **backend-owned** and role-based (student 45 min, professor 30 min, admin 15 min by default), exposed via `GET /auth/session-policy`. The frontend mirrors it for the warning modal/countdown; `PUBLIC_IDLE_*` are early-load fallbacks only.
- Server-side idle enforcement rejects requests whose `last_activity_at` exceeds the configured window; `last_activity_at` is updated on login and refresh.
- Logout and security-sensitive changes (password change/reset, MFA disable, admin deactivation, lockout actions) increment `token_version`, invalidating all outstanding JWTs. Password change/reset and MFA disable return a replacement pair for the acting client, so its own session survives while every other device is signed out. `POST /auth/logout` revokes server-side; the client refreshes the access token first if needed so revocation still succeeds after expiry.
- Idle timeout signs the user out and lands on `/auth/login?reason=idle` with a notice; an unrecoverable refresh (expired or revoked refresh token) redirects same-tab to `/auth/login?reason=session_expired`; a sign-out in another tab lands on `/auth/login?reason=signed_out_elsewhere`.
- Tokens are stored in `localStorage` (see `docs/architecture/security-model.md` for XSS exposure and revocation details).
- Frontend routes are client-side UX gates; the API is the authorization boundary. A direct `curl /admin` returns only the SvelteKit shell (nav labels + "Checking your session…"), never page data. Responses carry a nonce-based CSP, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS over HTTPS in production, and `X-Robots-Tag: noindex` on portal/auth routes; `robots.txt` disallows the same prefixes (ADR-097). Interactive API docs are served only when `DEBUG=true`, and API responses are `Cache-Control: no-store`.

## Features

| Feature          | Purpose                                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Session Entry    | Professor shows a session code; students enter it (the scan page also accepts a session QR where one is available)          |
| Student ID Check | Prefilled from the signed-in profile; the server rejects a number that does not match the account                           |
| GPS Verification | Ensures student is inside the classroom                                                                                     |
| Face Liveness    | Blink/head-turn evidence, server-graded, raises the cost of casual photo/replay attempts; live preview is mirrored selfie-style so left/right cues match on-screen movement (FaceScanner) |
| Offline Mode     | Saves attendance locally when no internet; auto-uploads later                                                               |
| Student Roster   | Import student from CSV file (with official email)                                                                          |
| Dashboard        | View attendance in real time                                                                                                |
| Analytics        | At-risk forecasting and recommendations for professors; admin analytics and professor reports now filter by session type (LEC/LAB) |
| Reports          | Download attendance reports (CSV/PDF/Print)                                                                                 |
| Data Tables      | Sortable columns, category + date-range filters, search, print                                                              |
| Advanced filters | Searchable student selector for quick-excuse; server-side filters, advanced filter panels, URL-synced state, filter chips on professor excuse/attendance pages |
| Attendance Dashboard | Professor attendance ledger with cascading filters, global aggregates, search, quick dates, and Class-based selection |
| Account Security | Strong passwords (Argon2id), OTP with a persisted per-OTP wrong-guess cap (`OTP_MAX_ATTEMPTS`, default 5) that invalidates the code, optional MFA, admin reset, escalating lockout (1/5/15/30/60/120 min, permanent after the maximum) with admin release/reset and successful-login reset; login OTP locks after 5 wrong guesses; password reuse is allowed during OTP-based recovery; Cloudflare Turnstile captcha (optional, config-gated); plain admin accounts capture a security question during the forced first-login password change so self-service recovery is available, while students, professors, and Super Admins keep the password-only flow (Super Admins use a break-glass recovery code, set via `/admin/profile` or `POST /auth/recovery-code`, and forgot-password step 1 reports `recovery_code_mode` for those accounts); `/admin/users` is now accessible to the admin role with role-based restrictions (no super_admin access, view-only hidden fields for other admins); the login per-email rate limit (20 req/60s) refunds its hit on an already-locked account (`rate_limit._limiter.release`) so the escalated lockout duration stays observable before the lock expires |

> **Professor active session**: the live session page (`/professor/sessions/active/{id}`) reflects authoritative lifecycle — its header reads "Scheduled:" / "Closed:" / "Active:" from `session.status`; a future-start session shows "Scheduled" with a "Class starts in" countdown; timers freeze only when closed; the class-end timer shows the actual scheduled class end time (`scheduled_end_time`) instead of a running countdown. Session duration is no longer capped by the offering's scheduled end time: a professor may set overtime, and the scan window runs for the full requested duration. Program, Year Level, Session Type, Academic Year, and Semester no longer sit in the header; they now appear in the collapsible **General session information** panel, alongside Duration and Present/Late windows. The page now exposes four collapsible `<details>` panels — **General session information**, **Schedule and time**, **Location**, **Attendance overview** — surfacing schedule/override provenance, classroom/geofence details, a `rejected` count, and compliance/participation rates (compliance = present/enrolled, participation = (present+late+excused)/enrolled). Counts now include `rejected`. Scan rejection on not-yet-started sessions is enforced server-side via `scheduled_start_time` (`session_not_started`), and on closed sessions via `expires_at` (`session_expired`). Student rows show `pending` when unscanned and the session is `scheduled`/`active`, and `absent` once it is `closed`; scanned students keep their server-decided status (`present`/`late`). The Active Sessions list now carries `pending_count` alongside `absent_count`. No migration needed — `scheduled_start_time` and `expires_at` already exist on the `sessions` table. Session status is derived as `scheduled`/`active`/`closed` (no status column). The page also renders a scannable QR code beside the session code that encodes a student join URL (`/student/scan?code=…`); students can scan it (camera/upload) or open the link directly, which auto-populates and verifies the code (including across auth redirects). The QR can be copied as a session code or exported as PNG. **Timing UI**: the scan window is the single primary countdown with a progress bar and an aria-live region; class end is a static, centered time shown only when it differs from the scan window (with "extended past class end"/"closes before class ends" badges), collapsing to "when scanning closes" when they coincide; closed sessions show "Class ended" only when the planned end has passed, otherwise "Closed early". The "Schedule and time" card clarifies override state, annotates the scan-window expiry, hides "Remaining to scheduled end" when closed, and renders "Actual end"/"Actual duration" only when closed. Timers are centered (align-items + justify-content center).

> **Registration**: students and professors self-register with email +
> password by **claiming** their admin-seeded record (official email lookup +
> OTP ownership proof — names are never typed). Admin accounts are seeded at
> deploy (Super Admin) or created by an existing admin; never
> self-registered. Students use First/Middle/Last names with a Section field;
> admins bulk-promote year + section each academic year.

## Tech Stack

| Component | Technology                                                                               |
| --------- | ---------------------------------------------------------------------------------------- |
| Backend   | Python (FastAPI, SQLAlchemy async, Alembic, Argon2id, PyJWT)                             |
| Frontend  | SvelteKit 2 (Svelte 5 runes) + TypeScript (strict)                                       |
| Database  | PostgreSQL 16                                                                            |
| Platform  | Progressive Web App (works on any device; planned)                                       |
| Tooling   | Docker / docker-compose, Ruff (backend lint/format), html5-qrcode (session QR), qrcode, zod, @mediapipe/tasks-vision |

The MediaPipe face-landmark model and its WASM runtime are vendored under
`frontend/static/` (`models/`, `wasm/`), so face enrollment needs no CDN.

## Prerequisites

- Python 3.12 (CI and Docker pin 3.12; the pinned mediapipe 0.10.x has no Python 3.13 wheels)
- Node.js 22.22.2+ (`frontend/package.json` engines; `.npmrc` sets `engine-strict=true`)
- Docker & Docker Compose (for Option A)

## Repository Layout

```
├── .editorconfig         # Editor defaults (UTF-8, LF, final newline; 4-space Python, tabs for frontend)
├── .gitignore            # Root-level ignores (env/venv, node, docker data, build output, .ruff_cache)
├── frontend/             # SvelteKit app — feature slices + routes (real API by default, opt-in mock)
│   ├── Dockerfile.dev    # Vite dev server on :5173 (node:22-alpine)
│   ├── Dockerfile.demo   # Production build served by `vite preview` for the demo tunnel
│   ├── vercel.json       # Static-asset header/noindex safety net when deployed on Vercel
│   ├── static/           # PWA manifest + icons, robots.txt, Leaflet marker images, and vendored MediaPipe assets (models/face_landmarker.task, wasm/)
│   ├── src/hooks.server.ts # Baseline security headers, portal/auth noindex, production HSTS
│   ├── src/service-worker.ts # Offline cache for queued scans + notification polling
 │   ├── src/routes/       # 51 +page.svelte files (50 pages + 1 /admin redirect stub): landing (Attendly) + about/cookies/privacy-policy, auth (login/register/forgot-password), student (dashboard/scan/schedule/history/profile/settings), professor (dashboard/courses/attendance/excuse-requests/reports/sessions + create/history/active/[id]/profile/settings + courses/[offeringId]/students), admin (dashboard/setup-wizard/analytics/attendance/audit-logs/excuses/users/profile + programs, students, professors, courses, offerings CRUD & archive/import, system/settings). The student scan and professor excuse-requests pages keep orchestration only and delegate their steps/dialogs to a route-local `components/` dir (`student/scan/components/`, `professor/excuse-requests/components/`)
│   └── src/lib/
│       ├── api/          # client.ts (fetch wrapper, real API unless PUBLIC_MOCK_MODE=true) + endpoints.ts (pure typed EndpointDefs, collected into an `endpoints` registry) + endpoints.mock.ts (named mock handlers/fixtures)
 │       ├── components/   # 27 shared components (see docs/developer/frontend-components.md), incl. `Pagination.svelte`, `FilterRail.svelte`, `ArchiveRosterPage.svelte`
 │       ├── features/     # 12 top-level dirs (+ analytics under admin = 13th conceptual slice): admin (9 sub-slices: analytics/audit/courses/excuses/liveness/offerings/programs/settings/setup-wizard), liveness, attendance (professor ledger, real API), auth, excuse (+ `labels.ts` display labels), notifications (poll.ts only), professor, report, session, settings, student, sync (+ `outbox.svelte.ts` reactive controller over the existing queue) — services + runes stores (auth, student, admin) + 20 feature components (dashboard/report plus the liveness scanners, admin analytics, enrollment, setup-wizard, offering/program editors, and the seven offering-detail components split from the page)
 │       └── shared/       # types/ (admin/attendance/auth/course/enrollment/excuse/liveness/professor/program/session/student/sync/user + index.ts), constants/ (app/roles/routes/status/terms), utils/ (format/gen/geo/timing/file/debounce/errors), actions/ (focusTrap), requestToken.ts (stale-response guard), theme.css (canonical controls)
├── backend/              # FastAPI app — vertical feature slices + Alembic
│   ├── src/
│   │   ├── main.py       # App entry point (/health, CORS, lifespan SELECT 1 on boot + cron scheduler, AppException handler)
│   │   ├── core/         # config.py (pydantic-settings), version.py (APP_VERSION), database.py (async engine + Base), security.py (Argon2id/JWT/OTP/recovery-grant/backup-code fingerprint, HMAC session codes + versioned QR payload), scheduler.py (APScheduler lifecycle), exceptions.py
│   │   ├── shared/       # enums.py (16 enums), mixins.py, base.py (CRUD base), pagination.py (bounds + normalize/paginate helpers), email.py (+ otp_email.py renderer), validators.py, captcha.py, rate_limit.py, cache.py, dependencies.py, csv_import.py, constants.py, exceptions.py (cross-feature exception taxonomy), query.py (apply_if + ILIKE helpers), audit.py, rates.py, storage.py, datetimes.py (UTC/end-of-day helpers), assignments.py (active assignment predicate), accounts.py (account display identity)
 │   │   ├── api/          # deps.py (_get_db, DbSession (function-scoped Depends), _get_current_user, _get_optional_current_user, require_role, AdminUser, *ServiceDep incl. SessionServiceDep) + router.py (23 routers over 15 mount paths, no prefix= arg — each APIRouter bakes its own prefix in)
│   │   ├── features/     # 18 slices: admin, analytics, attendance, auth, course, course_professor, dashboard, enrollment, excuse, face_enrollment, professor, program, reports, session, student, sync, system, upload
│   │   │   └── */        # model.py in 13 slices (22 classes; admin, dashboard, face_enrollment, reports, upload are model-less); see the router table below for mount points. 23 mounted routers over 24 *router*.py files — enrollment intentionally unmounted; service.py ×15, schema.py ×15, exceptions.py ×13, constants.py ×12
 │   │   └── tests/        # pytest suite — 1295 cases in 102 files. conftest.py (test_db_session, api_client/test_client, auth_headers, factories) + sync hand-rolled-fake tests + DB-backed async tests. Config: backend/pytest.ini
│   ├── alembic/          # env.py imports all 13 feature models; 31 revisions, head 768d6ae62710 (attempt-counter check constraint). Chain: 679a319c12d6 (baseline) → 2a437ca93c53 (MFA backup codes) → 33eabbfbfa6a (MFA code fingerprint) → c3e913d02be0 (enrollment created_at) → a562c3f8a6f7 (FK restrict) → d4e5f6a7b8c9 (risk staging) → e7f8a9b0c1d2 (app settings) → f4a9c2b7d103 (audit logs) → b1c4e7f0a2d6 (app-settings key) → 1e1582c4e9f8 (timestamp indexes) → c9d4e5f6a7b8 (drop users.username) → e8f9a0b1c2d3 (session types + offering components, D77) → f1a2b3c4d5e6 (term weeks, D86) → b2c3d4e5f6a7 (drop course_professors.semester) → c3d4e5f6a7b8 (repair assignment ranges) → d5e6f7a8b9c0 (demote duplicate primaries) → e6f7a8b9c0d1 (audit action index) → f7a8b9c0d1e2 (schedule override + geofence radius) → a8b9c0d1e2f3 (offering window defaults, D93) → b9c0d1e2f3a4 (start-window columns, D94) → 199665127004 (session is_remote) → 2a3b4c5d6e7f (geofence enabled) → g8h9i0j1k2l3 (face-embedding algorithm) → 850d6b2e1652 (lockout escalation) → ff8df9fe1302 (OTP failed attempts) → a19c02a79e75 (token_version) → c2d3e4f5a6b7 (last_activity_at) → h9i0j1k2l3m4 (Super Admin recovery fields) → 55d6238fab9f (attempt limit) → 150e539828ad (attempt counters) → 768d6ae62710 (attempt-counter check constraint)
│   ├── requirements.txt # Python dependencies (includes the pinned Ruff)
│   ├── pyproject.toml   # Ruff lint/format config (ADR-094)
│   ├── pytest.ini       # pytest config (testpaths, asyncio_mode, markers)
│   ├── test_seed_data.py # Seed CLI entry point → src/tests/seed_data.py (--scale small|medium|large|xl, --reset, --load-fixtures N)
│   ├── locustfile.py     # Concurrent-scan load harness (locust; 30 VUs over a pool of SEED-LOAD-* sessions)
│   ├── bench_timings.py  # One-shot risk-batch / backup timings + the import-safe helpers locustfile reuses
│   └── Dockerfile.dev    # Multi-stage: builder (venv /opt/venv) → runtime (uvicorn) → migrate (alembic upgrade head)
├── docker-compose.dev.yml # Local dev: PostgreSQL + migrations + API + frontend (+ api-test under profile: test)
├── demo/                 # Live-demo seed: `seed_demo.py` (idempotent super_admin + BSCS/BSIT/BSECE structure + offerings) + `rosters/` (students/professors/enrollments CSVs) — runbook in `demo/README.md`
└── docs/                 # Proposals, requirements, architecture, deployment, design, developer, guides, operations, presentations, project, testing
```

The displayed version has one constant per runtime: `frontend/src/lib/shared/constants/app.ts`
(rendered in all three portal footers) and `backend/src/core/version.py`
(OpenAPI `info.version` and the `version` field on `GET /health`). Both mirror
the latest release tag (`vX.Y.Z-alpha.N`) and are bumped together; the tag stays
authoritative.

### API router mounts

`api/router.py` mounts **23 routers over 15 mount paths** under `/api`, with no
`prefix=` argument — each `APIRouter` bakes its own prefix in. Two mounts are
shared by several features, so their inner paths must not collide. (`/api/admin/dashboard`
is a route on the `/admin` mount — `dashboard/admin_router.py` uses `prefix="/admin"`
with an inner `@router.get("/dashboard")` — not a separate mount.)

| Mount                        | Routers (feature/router)                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------- |
| `/api/auth`                  | `auth`                                                                                                    |
| `/api/admin`                 | `system` (audit-logs, system settings, academic-structure), `dashboard/admin_router` (`/dashboard`)       |
| `/api/admin/users`           | `admin`                                                                                                   |
| `/api/admin/programs`        | `program`                                                                                                 |
| `/api/admin/courses`         | `course/router`                                                                                           |
| `/api/admin/offerings`       | `course/offering_router`                                                                                  |
| `/api/admin/students`        | `student/admin_router`                                                                                    |
| `/api/admin/professors`      | `professor/admin_router`                                                                                  |
| `/api/admin/face-enrollment` | `face_enrollment`                                                                                         |
| `/api/admin/attendance`      | `attendance/admin_router` (liveness review)                                                               |
| `/api/admin/excuses`         | `excuse/admin_router`                                                                                     |
| `/api/admin/analytics`       | `analytics`                                                                                               |
| `/api/professor`             | `session`, `professor` (profile only), `excuse/professor_router`, `reports`, `dashboard/professor_router` |
| `/api/student`               | `student`, `attendance` (scan/precheck/history), `excuse/student_router`, `dashboard/student_router`      |
| `/api/upload`                | `upload`                                                                                                  |

`enrollment/router.py` is a stub and stays intentionally unmounted, so 24
`*router*.py` files exist for 23 routers over 15 mount paths.

## Getting Started

### Option A — Docker (recommended)

```bash
docker compose -f docker-compose.dev.yml up --build
```

This starts six services (four always-on plus two test profile):

- **Database**: PostgreSQL on `localhost:5432` (`attendance_sys`)
- **Migrations**: builds the `migrate` target of `backend/Dockerfile.dev` and runs `alembic upgrade head` once, applying the schema before the API boots
- **API**: builds the `runtime` target of `backend/Dockerfile.dev` — http://localhost:8000, health check at `/health`
- **Frontend (app)**: builds `frontend/Dockerfile.dev` — Vite dev server at http://localhost:5173 with HMR, source mounted for live reload
- **test-db-init** (only with `--profile test`): one-shot `postgres:16-alpine` that ensures the dedicated `attendance_test` database exists in the shared `db` container (idempotent — safe on existing `pgdata` volumes)
- **api-test** (only with `--profile test`): runs the pytest suite against `attendance_test` via `TEST_DATABASE_URL`, e.g. `docker compose -f docker-compose.dev.yml --profile test run --rm --build api-test`

The backend image is multi-stage: a `builder` stage creates a virtualenv at `/opt/venv` and installs dependencies, a `runtime` stage copies it in for the API, and a `migrate` stage reuses the runtime image with `alembic upgrade head` as its command.

### Manual backend

```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # then edit values
alembic upgrade head   # apply schema migrations
uvicorn main:app --reload --app-dir src
```

### Frontend

```bash
cd frontend
npm install
cp .env.example .env   # only PUBLIC_* vars reach the browser
npm run dev            # http://localhost:5173
```

> **Note**: `.npmrc` sets `engine-strict=true` — `npm install` fails if Node
> doesn't satisfy dependency engine ranges.

### Demo data

See [`demo/README.md`](demo/README.md) for the live-demo runbook:

```bash
python demo/seed_demo.py   # idempotent: super_admin (super@attendly.demo / Demo!1234) + programs/courses/offerings; also prints a break-glass recovery code (DemoRec1!234)
```

then import `demo/rosters/students.csv`, `professors.csv`, and `enrollments.csv` as shown in the runbook.

### Live demo via secure tunnel (optional)

For external access during a demo, use the demo compose file (keeps `docker-compose.dev.yml` unchanged):

```bash
cp backend/.env.demo.example backend/.env.demo   # fill in JWT_SECRET + FACE_EMBEDDING_ENCRYPTION_KEY (+ SMTP for OTP emails)
docker compose -f docker-compose.demo.yml --profile tunnel up --build
docker compose -f docker-compose.demo.yml logs -f tunnel   # share the https://*.trycloudflare.com URL
```

Only the frontend is exposed. The demo image serves a production build through
`vite preview`, and that preview proxy forwards `/api` to the local backend.
See [`docs/developer/demo-tunnel.md`](docs/developer/demo-tunnel.md).

## Environment Variables

Backend (`backend/.env.example`):

| Variable                          | Default                                                                | Purpose                                                                       |
| --------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `APP_NAME`                        | `Attendly`                                                             | API name / email brand name                                                   |
| `DEBUG`                           | `false`                                                                | Enables SQL echo; skips JWT_SECRET validation when `true`                     |
| `DATABASE_URL`                    | `postgresql+asyncpg://postgres:postgres@localhost:5432/attendance_sys` | Async PostgreSQL connection                                                   |
| `CORS_ORIGINS`                    | `http://localhost:5173`                                                | Allowed browser origins                                                       |
| `HMAC_SECRET_KEY`                 | _(empty)_                                                              | Used for secure session codes                                                 |
| `JWT_SECRET`                      | _(empty)_                                                              | Required when `DEBUG=false`; generate via `openssl rand -base64 32`           |
| `JWT_ALGORITHM`                   | `HS256`                                                                | JWT signing algorithm                                                         |
| `PREAUTH_TOKEN_EXPIRE_MINUTES`    | `5`                                                                    | Pre-auth (claim) token TTL                                                    |
| `RECOVERY_TOKEN_EXPIRE_MINUTES`   | `5`                                                                    | Forgot-password recovery-grant TTL                                            |
| `ACCESS_TOKEN_EXPIRE_MINUTES`     | `15`                                                                   | Access token TTL                                                              |
| `REFRESH_TOKEN_EXPIRE_DAYS`       | `7`                                                                    | Refresh token TTL                                                             |
| `IDLE_TIMEOUT_MINUTES_STUDENT`    | `45`                                                                   | Idle session timeout for students (minutes)                                   |
| `IDLE_TIMEOUT_MINUTES_PROFESSOR`  | `30`                                                                   | Idle session timeout for professors (minutes)                                 |
| `IDLE_TIMEOUT_MINUTES_ADMIN`      | `15`                                                                   | Idle session timeout for admins (minutes)                                     |
| `IDLE_WARNING_MINUTES`            | `5`                                                                    | Warning shown before idle logout (minutes)                                    |
| `LOCKOUT_ATTEMPTS`                | `5`                                                                    | Failed login attempts before lockout                                          |
| `LOCKOUT_DURATION_MINUTES`        | `15`                                                                   | Lockout duration after failed attempts                                        |
| `LOCKOUT_ESCALATION_MINUTES`      | `1,5,15,30,60,120`                                                    | Escalating lockout durations (minutes) by consecutive lockout count; caps at 120 |
| `FACE_MATCH_THRESHOLD`            | `0.70`                                                                 | Cosine threshold for server-side face matching                                |
| `FACE_REVIEW_BAND_LOW`            | `0.65`                                                                 | Lower bound of the review band                                                |
| `FACE_EMBEDDING_VERSION`          | `1`                                                                    | Embedding format version; bump to force re-enrollment                         |
| `FACE_EMBEDDING_MODEL`            | `mobilefacenet`                                                        | `mobilefacenet` (local ONNX) or fallback to landmarks                        |
| `MOBILEFACENET_MODEL_PATH`        | _(empty)_                                                              | Optional override path to the ONNX model                                      |
| `FACE_EMBEDDING_DIM`              | `512`                                                                  | Expected embedding dimension (128 or 512)                                    |
| `FACE_INPUT_SIZE`                 | `112`                                                                  | Aligned face size in pixels                                                  |
| `FACE_EMBEDDING_NORMALIZE`        | `minus_one_one`                                                        | Normalization mode for aligned faces                                          |
| `FACE_EMBEDDING_ENCRYPTION_KEY`   | _(empty)_                                                              | Legacy single base64 32-byte AES-256-GCM key; used when no keyring is configured and required in production without one |
| `FACE_EMBEDDING_ENCRYPTION_KEYS`  | _(unset)_                                                               | Optional JSON map of key versions to base64 32-byte keys; authoritative when non-empty and must include the active version |
| `FACE_EMBEDDING_ENCRYPTION_KEY_VERSION` | `1`                                                              | Active envelope key version; must exist in the keyring when configured       |
| `DEFAULT_PRESENT_WINDOW_MINUTES`  | `5`                                                                    | Default present window for sessions                                           |
| `DEFAULT_LATE_WINDOW_MINUTES`     | `10`                                                                   | Default late window for sessions                                              |
| `DEFAULT_GEOFENCE_RADIUS_METERS`  | `50`                                                                   | Default classroom geofence radius                                             |
| `DEFAULT_ATTENDANCE_ATTEMPT_LIMIT` | `3`                                                                    | Default per-student scan attempts per session (0 = unlimited)                 |
| `OTP_EXPIRES_MINUTES`             | `5`                                                                    | OTP code TTL                                                                  |
| `OTP_MAX_ATTEMPTS`                | `5`                                                                    | Wrong OTP guesses before the code is invalidated (`400 otp_max_attempts`)     |
| `BACKUP_STORAGE_TYPE`             | `local`                                                                | Backup backend: `local` or `s3`                                               |
| `BACKUP_LOCAL_DIR`                | `./backups`                                                            | Local backup directory                                                        |
| `BACKUP_S3_BUCKET`                | _(empty)_                                                              | S3 bucket (when using S3)                                                     |
| `BACKUP_S3_ENDPOINT`              | _(empty)_                                                              | S3-compatible endpoint                                                        |
| `BACKUP_S3_PREFIX`                | `backups/`                                                             | S3 key prefix                                                                 |
| `BACKUP_ENCRYPTION_KEY`           | _(empty)_                                                              | Backup encryption key                                                         |
| `BACKUP_ENCRYPTION_KEY_VERSION`   | `1`                                                                    | Encryption key version                                                        |
| `BACKUP_RETENTION_DAILY`          | `30`                                                                   | Daily backups to retain                                                       |
| `BACKUP_RETENTION_MONTHLY`        | `12`                                                                   | Monthly backups to retain                                                     |
| `BACKUP_EXCLUDE_OTP_CODES`        | `false`                                                                | Exclude OTP codes from backups                                                |
| `BACKUP_COMPRESSION_LEVEL`        | `6`                                                                    | pg_dump compression level                                                     |
| `RISK_ABSENCE_RATE_HIGH`          | `0.30`                                                                 | Absence rate threshold for high risk scoring                                  |
| `RISK_ABSENCE_RATE_MEDIUM`        | `0.15`                                                                 | Absence rate threshold for medium risk scoring                                |
| `RISK_STREAK_GAPS_HIGH`           | `3`                                                                    | Consecutive missed sessions that trigger high risk                            |
| `RISK_SYNC_LAG_HIGH`              | `5`                                                                    | Days of unsynced records that trigger high risk                               |
| `RISK_TREND_NEGATIVE`             | `-0.05`                                                                | Negative attendance trend slope threshold                                     |
| `RISK_BATCH_CRON`                 | `0 2 * * *`                                                            | Cron schedule for the risk-scoring batch job                                  |
| `RISK_BATCH_CHUNK_SIZE`           | `1000`                                                                 | Risk batch chunk size                                                         |
| `RISK_BATCH_WORKERS`              | `4`                                                                    | Concurrent risk batch workers                                                 |
| `RISK_BATCH_DRY_RUN`              | `false`                                                                | Dry-run flag for risk batch job                                               |
| `ATTACHMENTS_STORAGE_TYPE`        | `local`                                                                | Excuse attachment storage backend                                             |
| `ATTACHMENTS_MAX_BYTES`           | `5242880`                                                              | Maximum upload size for excuse attachments                                    |
| `ATTACHMENTS_LOCAL_DIR`           | `./attachments`                                                        | Where the `local` attachment backend writes                                   |
| `SMTP_HOST`                       | _(empty)_                                                              | Mail relay host; empty logs mail instead of sending it                        |
| `SMTP_PORT`                       | `587`                                                                  | Relay port (587 = STARTTLS, 465 = implicit TLS)                               |
| `SMTP_USER`                       | _(empty)_                                                              | Relay username                                                                |
| `SMTP_PASSWORD`                   | _(empty)_                                                              | Relay password                                                                |
| `SMTP_FROM`                       | _(empty)_                                                              | Envelope sender; falls back to `SMTP_USER`                                    |
| `SMTP_START_TLS`                  | `true`                                                                 | Use STARTTLS on port 587                                                      |
| `SMTP_USE_SSL`                    | `false`                                                                | Use implicit TLS on port 465                                                  |
| `SMTP_TIMEOUT_SECONDS`            | `10`                                                                   | Relay timeout                                                                 |
| `TURNSTILE_SECRET_KEY`            | _(empty)_                                                              | Cloudflare Turnstile captcha secret (optional)                                |
| `BENCHMARK_MODE`                  | `false`                                                                | Enables performance-benchmark endpoint                                        |
| `SCHEDULER_ENABLED`               | `true`                                                                 | Run the background cron scheduler (off = no crons)                            |
| `SCHEDULER_TIMEZONE`              | `UTC`                                                                  | Scheduler zoneinfo name; unknown values warn and fall back to UTC             |
| `SCHEDULER_MISFIRE_GRACE_SECONDS` | `300`                                                                  | Grace period for a missed cron fire                                           |
| `INSTITUTION_TIMEZONE`            | `UTC`                                                                  | Zone for class times and timetable labels (offering schedules, Today's Schedule status, My Schedule's today highlight and next-class countdown); unknown values warn and fall back to UTC |
| `BACKUP_CRON`                     | `0 3 * * *`                                                            | Cron schedule for the nightly encrypted backup                                |

`LOCUST_*` variables (`LOCUST_MIN_RPS`, `LOCUST_MAX_P95_MS`, `LOCUST_MAX_P99_MS`,
`LOCUST_MAX_DRAIN_S`, `LOCUST_POOL_SIZE`, `LOCUST_MEAN_WAIT_S`,
`LOCUST_QUEUE_STALE_S`, …) are read directly by `backend/locustfile.py` rather
than by `Settings()`, and gate the load run.

Frontend (`frontend/.env.example`):

| Variable                    | Default                 | Purpose                                                                      |
| --------------------------- | ----------------------- | ---------------------------------------------------------------------------- |
| `PUBLIC_API_URL`            | `http://localhost:8000` | Backend base URL exposed to the browser; read at build time and added to the CSP `connect-src` (leave empty for same-origin) |
| `PUBLIC_MOCK_MODE`          | `false`                 | `true` serves fixtures instead of calling the API; defaults to real requests |
| `PUBLIC_IDLE_TIMEOUT_MINUTES` | `45`                   | Early-load idle timeout fallback (minutes); backend policy takes precedence  |
| `PUBLIC_IDLE_WARNING_MINUTES` | `5`                    | Early-load idle warning fallback (minutes)                                  |
| `PUBLIC_TURNSTILE_SITE_KEY` | _(empty)_               | Cloudflare Turnstile site key (optional; needs the backend secret)           |

## Verification

Backend tests (Compose — realistic Postgres path):

```bash
docker compose -f docker-compose.dev.yml --profile test run --rm --build api-test
```

This runs the suite (**1295 cases across 102 files**) against the dedicated
`attendance_test` database: `test-db-init` creates it idempotently, then
`api-test` sets `TEST_DATABASE_URL=postgresql+asyncpg://postgres:postgres@db:5432/attendance_test`.
The suite runs `create_all`/`drop_all` per test, so it must never point at
`attendance_sys` — `api-test` deliberately sets no `DATABASE_URL`.

Or run it directly against the local venv — no Docker and no database are
needed, because `conftest.py` defaults to in-memory SQLite.

```bash
cd backend
PYTHONPATH=src .venv/bin/python -m pytest src/tests -q
```

`conftest.py` sets `DEBUG`, `JWT_SECRET`, `FACE_EMBEDDING_ENCRYPTION_KEY`, and
`INSTITUTION_TIMEZONE` before `core.config` is imported, so the suite needs no
env prefix. `PYTHONPATH=src`
keeps `core.*`/`features.*` importable for the module entry points that do not
go through pytest's package discovery.

To run the same suite against a real Postgres from the local venv (instead
of SQLite), create a dedicated test database first — the suite runs
`create_all`/`drop_all` per test, so never point `TEST_DATABASE_URL` at
`attendance_sys` itself (the Compose path above handles this automatically
via `test-db-init`):

```bash
docker compose -f docker-compose.dev.yml exec db \
  psql -U postgres -c "CREATE DATABASE attendance_test;"
```

```bash
cd backend
TEST_DATABASE_URL=postgresql+asyncpg://postgres:postgres@localhost:5432/attendance_test \
  PYTHONPATH=src .venv/bin/python -m pytest src/tests -q
```

Markers (`backend/pytest.ini`): `-m "not slow"`, `-m "not integration"`.

Coverage (no `--cov` in `addopts`, so a plain run stays fast):

```bash
cd backend && PYTHONPATH=src .venv/bin/python -m pytest src/tests -q \
  --cov=src/features --cov=src/shared --cov=src/core --cov-report=term-missing
```

Schema drift check (requires a reachable Postgres and `alembic`):

```bash
cd backend && alembic check    # expect: "No new upgrade operations detected"
```

Frontend typecheck (runs svelte-kit sync automatically):

```bash
cd frontend && npm run check
```

Frontend unit/component tests (Vitest + @testing-library/svelte):

```bash
cd frontend && npm run test            # single run
cd frontend && npm run test:watch      # watch mode
cd frontend && npm run test:coverage   # with v8 coverage -> ./coverage
```

Frontend watch mode:

```bash
cd frontend && npm run check:watch
```

Ruff is the backend linter and formatter (`backend/pyproject.toml`, pinned in
`backend/requirements.txt`; the `lint` CI job installs that exact pin and runs
`ruff check` / `ruff format --check` from `backend/` — ADR-094). Editor defaults
live in `.editorconfig`. The backend suite is 1295 cases across 102 files (403
sync + 816 async test functions, plus parametrized expansions).

The frontend suite is 399 cases across 49 files using Vitest + @testing-library/svelte
(jsdom) under `frontend/src/**/*.test.ts`; run it with `npm run test` / `npm run test:coverage`.

### CI

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every push to
`main`, every pull request, and manually via `workflow_dispatch`, as four
parallel jobs — rationale in [ADR-069](docs/project/decision-log.md) and
[ADR-094](docs/project/decision-log.md):

| Job          | Gate                                                                 | Needs                          |
| ------------ | -------------------------------------------------------------------- | ------------------------------ |
| `backend`    | `python -m pytest src/tests -q` — 1295 cases on in-memory SQLite      | nothing                        |
| `migrations` | `alembic upgrade head && alembic check`                              | a `postgres:16-alpine` service |
| `frontend`   | `npm ci && npm run check && npm run test:coverage && npm run build`  | nothing                        |
| `lint`       | `ruff check . && ruff format --check .` (from `backend/`)             | nothing                        |

No job reads a secret. The `migrations` job is the one that matters: the test
schema is built with `Base.metadata.create_all`, straight from the models, so
the suite exercises the migration chain in neither direction and **cannot** catch
drift (ADR-065). `alembic check` is the only thing that does — the local
equivalent is the schema drift check above.

CI **reports**; it only _blocks_ a merge once `backend`, `migrations`,
`frontend`, and `lint` are added as required status checks in the repository's
branch protection settings. **`main` is not protected today** — on a private repository
GitHub gates branch protection and rulesets behind a paid plan, so merges are
currently enforced by convention, not by the platform.

> **Note**: several test modules pin a fixed `NOW =
2026-09-27 12:00 UTC` fixture and are wall-clock sensitive —
> pre-existing clock sensitivity on `main`, not a regression.

## Deployment

See [`docs/deployment/deployment-workflow.md`](docs/deployment/deployment-workflow.md) for the free-tier guide: **Supabase** (DB) → **Fly.io** (API) → **Vercel** (frontend).

## Documentation

### Requirements

- [`docs/requirements/Attendly_SRS_Table_Format.pdf`](docs/requirements/Attendly_SRS_Table_Format.pdf) — software requirements specification (table format)

### Proposals

- [`docs/proposals/proposal.md`](docs/proposals/proposal.md) — full 11-section proposal
- [`docs/proposals/proposal_simple.md`](docs/proposals/proposal_simple.md) — 1-page summary
- [`docs/proposals/models.md`](docs/proposals/models.md) — catalog of models used in anti-spoofing/analytics
- [`docs/proposals/contributions.md`](docs/proposals/contributions.md) — honest CS contributions (offline liveness protocol)

### Architecture

- [`docs/architecture/project-structure.md`](docs/architecture/project-structure.md) — intended backend + frontend layout
- [`docs/architecture/frontend-architecture.md`](docs/architecture/frontend-architecture.md) — production-ready frontend structure
- [`docs/architecture/api-contracts.md`](docs/architecture/api-contracts.md) — full API endpoint inventory
- [`docs/architecture/offline-first.md`](docs/architecture/offline-first.md) — IndexedDB sync & conflict handling
- [`docs/architecture/security-model.md`](docs/architecture/security-model.md) — threat model, HTTP headers, CSP & mitigations
- [`docs/architecture/data-flow.md`](docs/architecture/data-flow.md) — sequence diagrams for all major flows
- [`docs/architecture/migration-strategy.md`](docs/architecture/migration-strategy.md) — Alembic migration plan
- [`docs/architecture/face-enrollment.md`](docs/architecture/face-enrollment.md) — face enrollment flow & current verification limitations
- [`docs/architecture/excuse-workflow.md`](docs/architecture/excuse-workflow.md) — state machine & permission matrix
- [`docs/architecture/risk-model.md`](docs/architecture/risk-model.md) — at-risk prediction & batch job spec
- [`docs/architecture/analytics.md`](docs/architecture/analytics.md) — admin analytics filters, rates, risk scoring, and result calculation
- [`docs/architecture/anti-spoofing.md`](docs/architecture/anti-spoofing.md) — scan anti-spoofing controls and result calculation
- [`docs/architecture/attendance-workflow/README.md`](docs/architecture/attendance-workflow/README.md) — layered attendance scan flow and data layer

### Deployment

- [`docs/deployment/deployment-workflow.md`](docs/deployment/deployment-workflow.md) — free-tier: Supabase → Fly.io → Vercel
- [`docs/deployment/backup-strategy.md`](docs/deployment/backup-strategy.md) — full pg_dump pipeline, encryption, retention
- [`docs/deployment/production-checklist.md`](docs/deployment/production-checklist.md) — secrets, CORS, HTTP headers, storage, first-admin seeding
- [`docs/deployment/email-setup.md`](docs/deployment/email-setup.md) — SMTP/OTP enablement, verification, credential rotation & outage runbook

### Design

- [`docs/design/database-er.md`](docs/design/database-er.md) — entity-relationship diagram (22 tables landed)
- [`docs/design/wireframes.md`](docs/design/wireframes.md) — screen wireframes

### Developer

- [`docs/developer/backend-setup.md`](docs/developer/backend-setup.md) — Docker Compose, env setup, Alembic, seed script
- [`docs/developer/frontend-setup.md`](docs/developer/frontend-setup.md) — Node, runes mode, production build/headers, service worker
- [`docs/developer/demo-tunnel.md`](docs/developer/demo-tunnel.md) — temporary secure tunnel for live demos (Cloudflare)
- [`docs/developer/coding-standards.md`](docs/developer/coding-standards.md) — Python, TypeScript/Svelte, git conventions
- [`docs/developer/feature-template.md`](docs/developer/feature-template.md) — vertical-slice checklist (model→router→frontend)

### Guides

- [`docs/guides/admin-manual.md`](docs/guides/admin-manual.md) — program setup, imports, assignment, analytics, backup
- [`docs/guides/professor-manual.md`](docs/guides/professor-manual.md) — sessions, windows, excuses, reports
- [`docs/guides/student-manual.md`](docs/guides/student-manual.md) — scan flow, offline, excuses, calendar
- [`docs/guides/face-enrollment-guide.md`](docs/guides/face-enrollment-guide.md) — 3-photo upload or live-camera capture script, current limitations & privacy notes

### Operations

- [`docs/operations/runbooks.md`](docs/operations/runbooks.md) — restore, rollback, unlock, re-enroll, sync-clear, key rotation
- [`docs/operations/monitoring.md`](docs/operations/monitoring.md) — health endpoints, metrics, SLOs
- [`docs/operations/incident-response.md`](docs/operations/incident-response.md) — spoof spike, DB outage, sync flood, backup drill

### Project

- [`docs/project/roadmap.md`](docs/project/roadmap.md) — 13-phase implementation roadmap (Phase 0–12; 0, 9 and 12 marked `[Done]`)
- [`docs/project/decision-log.md`](docs/project/decision-log.md) — authoritative decision log (D1–D83, ADR-001–ADR-104)
- [`docs/project/glossary.md`](docs/project/glossary.md) — terminology definitions

### Testing

- [`docs/testing/test-plan.md`](docs/testing/test-plan.md) — portal×feature matrix & decision coverage
- [`docs/testing/test-data.md`](docs/testing/test-data.md) — seed spec (3 programs, 42 students, 6-week history)
- [`docs/testing/performance-benchmarks.md`](docs/testing/performance-benchmarks.md) — scan latency, concurrent sync, risk batch targets

### Presentations

- [`docs/presentations/presentation-slides.md`](docs/presentations/presentation-slides.md) — slide content
- [`docs/presentations/presentation.pptx`](docs/presentations/presentation.pptx) — slide deck

## Project Status

Every phase of the [13-phase roadmap](docs/project/roadmap.md) has landed its
backend deliverables; Phases 0, 9 and 12 are explicitly marked `[Done]`, and the
roadmap is the authority on per-phase status. The frontend calls the real API by
default (`PUBLIC_MOCK_MODE=false`) — mock mode is opt-in for UI work.

| Area       | Status                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend    | 18 feature slices / 22 model classes / 22 tables; 23 routers over 15 mount paths under `/api` (see the mount table above); head migration `768d6ae62710` (31 revisions; the latest revisions add the per-student attendance attempt limit, durable attempt counters, and an attempt-counter check constraint, plus `users.token_version` for session revocation and Super Admin recovery fields); APScheduler crons for the 02:00 risk batch and 03:00 backup; `AppException` handler, lifespan `SELECT 1` boot check, shared `rates.py`/`schedule.py`/`audit.py`/`email.py` infra                                                |
| Frontend   | 51 +page.svelte files (50 pages across landing/auth/student/professor/admin + 1 /admin redirect stub); 12 top-level feature dirs (+ analytics under admin) (`admin` has 9 sub-slices) + runes stores (auth, student, professor, admin) + 20 feature components and 27 shared ones (incl. `RadiusSelector`, `Pagination`, `FilterRail`, `ArchiveRosterPage`, `AcademicYearPicker`); typed `api/client.ts` + an `EndpointDef` registry with mock handlers in `api/endpoints.mock.ts`; PWA via `static/manifest.webmanifest` and `src/service-worker.ts`. The student scan and professor excuse-requests pages keep orchestration only (step state machine, network calls, timers, URL sync, one window-level Escape handler) and delegate their steps/dialogs to route-local `components/` dirs, with the scan outbox UI in `features/sync/outbox.svelte.ts` and excuse display labels in `features/excuse/labels.ts`; student scan now runs a bounded GPS location check (accuracy/distance/radius feedback, retry, continue gating) before face liveness; `ClassroomMapPicker` shows a radius circle, a distinct GPS marker, an accuracy circle (radius = reported horizontal accuracy) and a "Use my location" control that targets a fixed 50 m high-accuracy fix independent of the geofence radius; scan surfaces specific 422 validation details as friendly copy and guards against a missing captured face frame; professor dashboard course-identity join is re-warmed per login and invalidated on logout/account switch (`invalidateCourseCache`), preventing stale generic “Offering N” rows; student scan confirmation now displays the session's scheduled start time (`scheduledStartTime`, from `sessions.scheduled_start_time`, including overridden values) before attendance confirmation, cached for offline reuse; rejected liveness evidence now triggers an email to the student with the admin's reason and retake availability, and the student history page offers "Retake Attendance" while the session is still open; professor excuse requests now use a searchable student selector plus advanced, URL-synced filters and filter chips; the quick-excuse modal now resolves the selected student's enrolled courses from the offering rosters and lists them first in the course picker, with the selected course filtering the session dropdown; the attendance ledger adds a collapsible advanced filter panel; admin attendance analytics dashboard (KPIs, status distribution, per-course table, detailed records with instructor, pagination, exports); admin analytics filter rail redesigned to a labeled responsive grid with presets, auto-apply, shared pagination, drill-down, and student-name search on at-risk/staging, now extracted as the shared `FilterRail.svelte` used by both the analytics page and the attendance snapshot (preset date math in `filter-rail.ts`); the student/professor archive pages are thin wrappers over the shared `ArchiveRosterPage.svelte`; list stores use `shared/requestToken.ts` monotonic guards so a stale response cannot overwrite a newer one; canonical `.btn`/`.form-input`/`.error-banner` controls live in `theme.css` with only documented context variants kept per page; Add Offering modal now uses an academic-year picker and a per-meeting interactive map (ClassroomMapPicker) for coordinates, with section grouping, required markers, and field-level validation; admin student/professor/program/offerings forms now align with `/admin/courses` (field-level validation, inline errors/hints, required markers, reactivate confirmations, green reactivate styling), student edit pre-populates Program/Year and enforces required fields, and offering settings use inline field errors; **student scan location step** now hides "Retry Location" once the location is accepted, and every scan action uses the shared canonical `.btn` variants (including compact `.btn-sm` in the queue banner, with disabled styling from the global `.btn:disabled`); **session timing UI** now shows a visual timeline bar, duration preset chips, inline window-fit validation, and a confirmation panel restating scan window vs. class end on the create page, and a single centered scan-window countdown with a progress bar, overtime/shortened badges, and a clarified "Schedule and time" details card on the active page; the professor dashboard's "Class ends" metric now uses the scheduled end time instead of the scan-window expiry; the admin offering detail page is split into seven focused components (settings, danger zone, meetings, assignments, bulk enrollment, add student, unenroll) under `features/admin/offerings/components/`, with inactive tabs kept mounted behind `hidden` so inline drafts survive tab switches; endpoint mocks are now named handlers in `api/endpoints.mock.ts` instead of inline fixtures in `api/endpoints.ts`; the student dashboard's Today's Schedule is filtered and labelled in `INSTITUTION_TIMEZONE` with upcoming/in-progress/completed status that re-labels live from the server clock; My Schedule highlights the institution's day and counts down to the next class in the same zone |
| Schema     | 22 tables modelled and migrated, including `app_settings`, `audit_logs`, `student_risk_scores_staging`, `mfa_backup_codes`, `offering_components` and `attendance_attempt_counters` ([ERD](docs/design/database-er.md)); `sessions.session_type` and offering components are persisted (D77); `users.username` removed (D73, email is the whole identity); course `units` are an exact weekly-hours requirement (D79–D82) and are stored as an integer with a minimum of 1 and no hardcoded maximum              |
| Tests      | 1295 backend cases in 102 files (SQLite by default, or `TEST_DATABASE_URL` for Postgres), run through the `api-test` Compose service or the local venv; frontend: 399 Vitest unit/component cases in 49 files (co-located `*.test.ts` + `src/testing/` helpers) plus `npm run check`; coverage thresholds enforced in CI (20/16/15/23)                                                                                                                                                                                                           |
| Benchmarks | Measured load run 2026-10-04: 11.0 scans/s over 300s, p95 26ms, p99 33ms, 0 duplicate rejections; risk batch 4.2s for 10,058 students. Backup (2026-12-16, 10,000 students): 0.8s end-to-end, decrypt + restore verified — see [performance-benchmarks.md](docs/testing/performance-benchmarks.md) §7                                                                                                                                    |

The remaining known gaps are operational rather than structural: Phase 10
(production launch) and Phase 11 (ongoing operations) are deployment and process
work, not code.
