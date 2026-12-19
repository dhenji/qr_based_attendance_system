# Production Checklist

> Pre-launch checklist for deploying the QR Attendance System to production.
> Every item must be verified before go-live. References:
> [Deployment Workflow](deployment-workflow.md), [Backup Strategy](backup-strategy.md),
> [Security Model](../architecture/security-model.md), [Database ER](../design/database-er.md),
> [Migration Strategy](../architecture/migration-strategy.md).

---

## Table of Contents

1. [Secrets & Environment Variables](#1-secrets--environment-variables)
2. [CORS Configuration](#2-cors-configuration)
3. [Authentication & Security](#3-authentication--security)
4. [Database](#4-database)
5. [Object Storage](#5-object-storage)
6. [Backup Pipeline](#6-backup-pipeline)
7. [Email / SMTP](#7-email--smtp)
8. [Frontend Configuration](#8-frontend-configuration)
9. [First Admin Account](#9-first-admin-account)
10. [Post-Deploy Verification](#10-post-deploy-verification)

---

## 1. Secrets & Environment Variables

### Backend (Fly.io secrets or `.env`)

| Variable                         | Required | Value / Source             | Notes                                                         |
| -------------------------------- | -------- | -------------------------- | ------------------------------------------------------------- |
| `DATABASE_URL`                   | Yes      | Supabase connection string | `postgresql+asyncpg://postgres:PASS@db.REF.supabase.co:5432/postgres` — the app and Alembic both require the async driver. `psql`/`pg_dump` take the same URL with `+asyncpg` stripped (see §4) |
| `DEBUG`                          | Yes      | `false`                    | Enables JWT_SECRET validation; `false` disables `/docs`, `/redoc`, and `/openapi.json` |
| `JWT_SECRET`                     | Yes      | `openssl rand -base64 32`  | Required when DEBUG=false                                     |
| `JWT_ALGORITHM`                  | Yes      | `HS256`                    | Default                                                       |
| `ACCESS_TOKEN_EXPIRE_MINUTES`    | Yes      | `15`                       | Or per policy                                                 |
| `REFRESH_TOKEN_EXPIRE_DAYS`      | Yes      | `7`                        | Or per policy                                                 |
| `HMAC_SECRET_KEY`                | Yes      | `openssl rand -base64 32`  | For session-code derivation                                   |
| `CORS_ORIGINS`                   | Yes      | Vercel frontend URL        | `https://attendance-system.vercel.app`                                 |
| `TRUSTED_PROXY_CIDRS`          | If behind proxy | LB/ingress CIDRs, comma-separated | Empty = trust nothing (dev default). Behind an ingress with this empty, every IP-keyed rate limit is shared deployment-wide — see §3 |
| `BACKUP_ENCRYPTION_KEY`          | Yes      | `openssl rand -base64 32`  | Passphrase for the AES-256-GCM backup container               |
| `BACKUP_ENCRYPTION_KEY_VERSION`  | Yes      | `1`                        | Increment on key rotation                                     |
| `BACKUP_STORAGE_TYPE`            | Yes      | `local` or `s3`            | `local` for dev, `s3` for prod                                |
| `BACKUP_LOCAL_DIR`               | If local | `./backups`                | Ignored if storage_type=s3                                    |
| `BACKUP_S3_BUCKET`               | If s3    | S3 bucket name             |                                                               |
| `BACKUP_S3_ENDPOINT`             | If s3    | S3 endpoint URL            |                                                               |
| `BACKUP_S3_PREFIX`               | If s3    | `backups/`                 |                                                               |
| `BACKUP_RETENTION_DAILY`         | Yes      | `30`                       | Default                                                       |
| `BACKUP_RETENTION_MONTHLY`       | Yes      | `12`                       | Default                                                       |
| `FACE_MATCH_THRESHOLD`           | Yes      | `0.7`                      | Cosine-similarity pass threshold for server-side face matching (review band 0.65–0.70) |
| `FACE_REVIEW_BAND_LOW`           | Yes      | `0.65`                     | Lower bound of the manual-review band                         |
| `FACE_EMBEDDING_VERSION`         | Yes      | `1`                        | Embedding format version                                      |
| `FACE_EMBEDDING_ENCRYPTION_KEY`  | If no keyring | `openssl rand -base64 32` | Legacy base64 32-byte AES-256-GCM key for face embeddings; **separate from `BACKUP_ENCRYPTION_KEY`** |
| `FACE_EMBEDDING_ENCRYPTION_KEYS` | Recommended for rotation | _(unset)_ | Optional JSON map of envelope versions to base64 32-byte keys; authoritative when non-empty |
| `FACE_EMBEDDING_ENCRYPTION_KEY_VERSION` | Yes | `1` | Active envelope version; must exist in the keyring when configured. Production must provide a key or keyring |
| `DEFAULT_PRESENT_WINDOW_MINUTES` | Yes      | `5`                        | Course default                                                |
| `DEFAULT_LATE_WINDOW_MINUTES`    | Yes      | `10`                       | Course default                                                |
| `INSTITUTION_TIMEZONE`           | Yes      | `UTC`                      | zoneinfo name for class times, session scheduling, Today's Schedule, and the student timetable. An unknown one logs a warning and falls back to UTC |
| `RISK_ABSENCE_RATE_HIGH`         | Yes      | `0.30`                     | D35                                                           |
| `RISK_ABSENCE_RATE_MEDIUM`       | Yes      | `0.15`                     | D35                                                           |
| `RISK_STREAK_GAPS_HIGH`          | Yes      | `3`                        | D35                                                           |
| `RISK_SYNC_LAG_HIGH`             | Yes      | `5`                        | D35                                                           |
| `RISK_TREND_NEGATIVE`            | Yes      | `-0.05`                    | D35                                                           |
| `RISK_BATCH_CRON`                | Yes      | `0 2 * * *`                | Nightly 2 AM                                                  |
| `BACKUP_CRON`                    | Yes      | `0 3 * * *`                | Nightly 3 AM. An hour after `RISK_BATCH_CRON`, so the two heavy jobs never overlap |
| `SCHEDULER_ENABLED`              | No       | `true`                     | Set `false` to run the API with no cron jobs at all            |
| `SCHEDULER_TIMEZONE`             | No       | `UTC`                      | zoneinfo name. An unknown one logs a warning and falls back to UTC |
| `SCHEDULER_MISFIRE_GRACE_SECONDS`| No       | `300`                      | How late a missed run may still start                          |
| `ATTACHMENTS_STORAGE_TYPE`       | Yes      | `local` or `s3`            | Same as backup storage                                        |
| `ATTACHMENTS_MAX_BYTES`          | Yes      | `5242880`                  | 5 MiB                                                         |

### Frontend (Vercel env vars)

| Variable         | Required        | Value          | Notes                                                                                       |
| ---------------- | --------------- | -------------- | ------------------------------------------------------------------------------------------- |
| `PUBLIC_API_URL` | Yes (cross-origin) | Fly.io API URL | Build-time value (`https://attendance-system-api.fly.dev`); also added to the CSP `connect-src`. Leave empty only for same-origin proxy deployments. |

### Verification

```bash
# Backend: check all env vars are set (no empty required vars)
fly secrets list --app attendance-system-api

# Frontend: check PUBLIC_API_URL is correct
# Vercel dashboard → Settings → Environment Variables
```

---

## 2. CORS Configuration

| Item                | Value                                             | Notes                                    |
| ------------------- | ------------------------------------------------- | ---------------------------------------- |
| `CORS_ORIGINS`      | `https://attendance-system.vercel.app`                     | Must match Vercel deployment URL exactly |
| `allow_credentials` | `true`                                            | Client sends `credentials: 'include'`; auth is still bearer JWT, not cookie-based |
| `allow_methods`     | `["GET","POST","PUT","PATCH","DELETE","OPTIONS"]` |                                          |
| `allow_headers`     | `["*"]`                                           | Or restrict to known headers             |

### Verification

```bash
# From browser dev tools, check for CORS errors on API calls
# Or test with curl:
curl -I -X OPTIONS https://attendance-system-api.fly.dev/health \
    -H "Origin: https://attendance-system.vercel.app" \
    -H "Access-Control-Request-Method: GET"
# Expected: Access-Control-Allow-Origin header present
```

---

## 3. Authentication & Security

### JWT Configuration

| Item                          | Check                                                     |
| ----------------------------- | --------------------------------------------------------- |
| `JWT_SECRET`                  | Set and non-empty (validated at startup when DEBUG=false) |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | Set to reasonable value (15 min)                        |
| `REFRESH_TOKEN_EXPIRE_DAYS`   | Set to reasonable value (7–30 days)                       |

### HMAC Session Codes

| Item              | Check                                             |
| ----------------- | ------------------------------------------------- |
| `HMAC_SECRET_KEY` | Set, random, never committed to git               |
| Session codes     | Verify a test session generates a valid HMAC code |

### Account Security

| Item                 | Check                                         |
| -------------------- | --------------------------------------------- |
| Failed login lockout | Verify account locks after N failed attempts  |
| MFA                  | TOTP setup works for admin/professor accounts |
| Password policy      | Enforced minimum length/complexity            |
| OTP expiry           | OTP codes expire after configured duration    |

### HTTP Security Headers

The header layer is independent of the auth model (ADR-097):

- **Frontend:** `src/hooks.server.ts` sets `X-Content-Type-Options`,
  `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`,
  `Cross-Origin-Opener-Policy`, `X-DNS-Prefetch-Control`, and
  `X-Robots-Tag: noindex` on `/admin`, `/professor`, `/student`, and `/auth`.
  HSTS is emitted only for a production build over HTTPS, including a
  TLS-terminating proxy's `X-Forwarded-Proto: https`.
- **CSP:** nonce-based, configured in `vite.config.ts`; production excludes the
  Vite HMR websocket and localhost API fallback. `PUBLIC_API_URL` must be set in
  the build environment when the API is on a separate origin, because its
  origin is added to `connect-src`.
- **API:** `SecurityHeadersMiddleware` adds `nosniff`,
  `Referrer-Policy: no-referrer`, `Cache-Control: no-store` on `/api`, and HSTS
  when `DEBUG=false`.
- **Static assets:** `hooks.server.ts` does not run for them; `vercel.json`
  repeats the static-safe subset on Vercel. A different host must add its own
  equivalent header layer.

`robots.txt` disallows the portal/auth/API prefixes, and interactive API docs
are disabled in production (`DEBUG=false`); do not re-enable them on a public
host.

#### Verification

```bash
# Frontend: CSP + framing/referrer headers on the HTML shell
curl -sI https://attendance-system.vercel.app/ \
  | grep -Ei 'content-security-policy|x-frame-options|referrer-policy|strict-transport-security'

# API: no-store on authenticated payloads + no public Swagger UI
curl -sI https://attendance-system-api.fly.dev/api/admin/users \
  | grep -Ei 'cache-control|x-content-type-options|referrer-policy|strict-transport-security'
curl -s -o /dev/null -w '%{http_code}\n' https://attendance-system-api.fly.dev/docs
# Expected: 404 with DEBUG=false
```

### Bot Protection — Turnstile (Optional)

Turnstile is **key-gated** (ADR-053): while `TURNSTILE_SECRET_KEY` is empty the
server-side check is a pass-through no-op, so the captcha is turned on and off
purely via env. When enabled it gates `POST /api/auth/login` and
`POST /api/auth/forgot-password` (step 1) — registration/claim is **not** gated.
When disabled, rate limiting and account lockout (D25) are the bot protection.

| Variable                    | Where    | Value                      |
| --------------------------- | -------- | -------------------------- |
| `PUBLIC_TURNSTILE_SITE_KEY` | Frontend | Cloudflare widget site key |
| `TURNSTILE_SECRET_KEY`      | Backend  | Cloudflare widget secret   |

> **Set both keys or neither.** The site key alone is safe — the widget renders
> and the backend skips verification. The secret alone is **not**: the widget
> stays hidden, no token is ever sent, and every login / forgot-password step 1
> returns `400 invalid_captcha`.

#### How to Enable

1. **Create the widget** — Cloudflare dashboard → Turnstile → *Add site*, and
   list every hostname the frontend is served from (e.g.
   `attendance-system.vercel.app`); a widget only accepts challenges from its
   listed hostnames.
2. **Set the frontend site key** — `PUBLIC_TURNSTILE_SITE_KEY` in the Vercel
   project env. `PUBLIC_*` vars are inlined at build time, so **redeploy the
   frontend** afterwards; an existing deployment will not pick it up.
3. **Set the backend secret** — `TURNSTILE_SECRET_KEY` in the backend env
   (`fly secrets set TURNSTILE_SECRET_KEY="YOUR_TURNSTILE_SECRET"`, which
   restarts the API).
4. **Verify** — using the commands below, on the deployed frontend.

Steps 2 → 3 is the safe order: the widget can ship before enforcement, not the
other way around.

#### Verification

```bash
# With TURNSTILE_SECRET_KEY set, a tokenless login must be rejected:
curl -i -X POST https://attendance-system-api.fly.dev/api/auth/login \
    -H "Content-Type: application/json" \
    -d '{"email":"admin@example.com","password":"whatever"}'
# Expected: 400 invalid_captcha
# Anything else means TURNSTILE_SECRET_KEY is still empty (captcha not enabled).

# Then load https://attendance-system.vercel.app/auth/login — the Turnstile
# widget must render, and login must succeed once it is solved.
```

Cloudflare's dummy always-pass pair — site key `1x00000000000000000000AA`,
secret `1x0000000000000000000000000000000AA` — exercises the wiring without a
real challenge; swap in the real pair before go-live.

#### Rollback

Unset `TURNSTILE_SECRET_KEY` (backend) and `PUBLIC_TURNSTILE_SITE_KEY`
(frontend), then restart/redeploy: the API reverts to pass-through and the
widget disappears. Rate limiting and account lockout (D25) remain in force.

### Reverse Proxy / Client IP

| Item                  | Check                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| `TRUSTED_PROXY_CIDRS` | Set to the ingress/LB CIDRs when behind a proxy; empty otherwise                                   |
| Rate-limit keying     | IP-keyed buckets (`/api/auth/login*`, scan, risk-refresh) resolve per client, not per proxy            |

All rate limits and Turnstile `remoteip` resolve through `client_ip()`: the direct
peer by default, or the leftmost `X-Forwarded-For` entry **only** when the peer
itself is inside `TRUSTED_PROXY_CIDRS`. An untrusted peer's header is always
ignored, so a client cannot pick its own bucket. With the setting empty behind a
balancer, every IP-keyed bucket collapses onto the balancer's address — 20
logins/min and 15 OTP failures/5 min **deployment-wide**. The per-email caps
(`423`) stay correct regardless of proxying.

### Face Embedding Security

| Item                   | Check                                                        |
| ---------------------- | ------------------------------------------------------------ |
| `FACE_MATCH_THRESHOLD` | Set to `0.7` (default); pass threshold for server-side cosine similarity (review band 0.65–0.70) |
| Embedding encryption   | **Implemented** — new writes store an AES-256-GCM `FACEENC1` envelope under the active key version (`FACE_EMBEDDING_ENCRYPTION_KEYS` keyring, or legacy `FACE_EMBEDDING_ENCRYPTION_KEY`; base64 32 bytes, distinct from the backup key). Verify secrets with `fly secrets list`; after deploying encryption-aware code, from `backend/` run `PYTHONPATH=src .venv/bin/python -m features.face_enrollment.backfill_cli` to encrypt any legacy plaintext rows, then re-run with `--verify-only` and confirm `plaintext_remaining=0` |
| Key rotation           | Versioned keyring reads retained versions while writes use the active version; `features.face_enrollment.rotation_cli` rewraps and verifies rows. Follow [Runbook 9](../operations/runbooks.md#runbook-9-rotate-face-embedding-encryption-keys) for staged rollout, cache-clearing restart, and backup-restore key retention |
| Decryption failures    | Missing key or missing key version, tampered/transplanted ciphertext, or unsupported envelope returns 503 `face_embedding_unavailable`, is logged, and does not consume a scan attempt or overwrite the stored bytes |
| Version gating         | Student device downloads embedding only when version changes |

### Verification

```bash
# Test JWT validation
curl http://localhost:8000/health  # Should work without auth

# Test invalid token rejection
curl -H "Authorization: Bearer invalid_token" \
    http://localhost:8000/api/admin/students
# Expected: 401 Unauthorized
```

---

## 4. Database

### Schema Verification

```bash
# Connect to production DB and verify all tables exist.
# psql needs the libpq form, so strip the async driver suffix once:
PGURL="${DATABASE_URL/postgresql+asyncpg/postgresql}"
psql "$PGURL" -c "\dt"

# Expected tables (22):
# users, otp_codes, programs, year_levels, courses, course_offerings,
# offering_components, course_professors, students, professors, enrollments,
# sessions, attendance_records, attendance_attempt_counters, excuse_requests,
# student_risk_scores, student_risk_scores_staging, sync_queue, backup_log,
# app_settings, audit_logs, mfa_backup_codes
```

### Migration Status

```bash
cd backend
DATABASE_URL="$DATABASE_URL" alembic current
# Should show the latest migration revision
```

### Indexes

```sql
-- Verify critical indexes exist
SELECT indexname, tablename
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname LIKE 'ix_%'
ORDER BY tablename, indexname;
```

### Constraints

```sql
-- Verify CHECK constraints
SELECT conname, contype, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid IN (
    SELECT oid FROM pg_class WHERE relname IN ('sessions', 'attendance_records')
)
AND contype = 'c';
```

---

## 5. Object Storage

### Backup Storage

| Item                  | Check                                          |
| --------------------- | ---------------------------------------------- |
| `BACKUP_STORAGE_TYPE` | Set to `s3` for production                     |
| `BACKUP_S3_BUCKET`    | Bucket exists and is accessible                |
| `BACKUP_S3_ENDPOINT`  | Correct S3-compatible endpoint                 |
| `BACKUP_S3_PREFIX`    | Set (e.g., `backups/`)                         |
| Bucket permissions    | Write access from API, read access for restore |

### Attachment Storage

| Item                       | Check                                     |
| -------------------------- | ----------------------------------------- |
| `ATTACHMENTS_STORAGE_TYPE` | Set to same as backup storage             |
| Presigned URL generation   | Test uploading an excuse attachment       |
| Max file size              | `ATTACHMENTS_MAX_BYTES` set appropriately |

### Verification

```bash
# Test S3 write
aws s3 ls s3://$BACKUP_S3_BUCKET/ --recursive | head -5

# Test face enrollment upload (real 512-d embedding; front/left/right are required)
curl -X POST http://localhost:8000/api/admin/face-enrollment/1 \
    -F "front=@front.jpg" \
    -F "left=@left.jpg" \
    -F "right=@right.jpg" \
    -H "Authorization: Bearer $ADMIN_TOKEN"
```

---

## 6. Backup Pipeline

### Pre-Launch Backup Test

```bash
# Trigger a backup via API
curl -X POST http://localhost:8000/api/admin/backups \
    -H "Authorization: Bearer $ADMIN_TOKEN"

# Verify in backup_log
psql "$PGURL" -c \
    "SELECT * FROM backup_log ORDER BY id DESC LIMIT 3;"
```

### Cron Schedule

| Item                    | Check                                                   |
| ----------------------- | ------------------------------------------------------- |
| Backup cron configured  | `BACKUP_CRON="0 3 * * *"` (an hour after the 02:00 risk batch) |
| Cron owner              | Crons run **in the API process**. `SCHEDULER_ENABLED=false` hands them to an external scheduler instead |
| Retention pruning       | Runs after backup (30 daily, 12 monthly)                |
| Backup key rotation     | Documented procedure in runbook 6                       |
| `pg_dump` present       | The image needs `postgresql-client`, or the nightly backup fails with `backup_failed` |
| Decrypt helper          | `features.system.backup_cli` ships under `src/`; run it with `PYTHONPATH=src` and `BACKUP_ENCRYPTION_KEY` |
| Encryption dependency   | `cryptography` installs from `requirements.txt`; the pipeline does not need an `openssl` binary |

> **Note:** the sample production `Dockerfile` in `deployment-workflow.md`
> installs `postgresql-client`, so the backup pipeline has `pg_dump`. Encryption
> is in-process (`cryptography`), so the image does not need `openssl`.

### Verification

```bash
# Check backup_log for recent completed backup
psql "$PGURL" -c \
    "SELECT filename, status, size_bytes, started_at, finished_at
     FROM backup_log WHERE kind='full' AND status='completed'
     ORDER BY finished_at DESC LIMIT 1;"
```

---

## 7. Email / SMTP

Email carries login OTPs (mandatory for most accounts), claim-registration and
forgot-password codes, and excuse notifications. **A broken relay blocks
sign-in** for every non-MFA user, and the API reports success regardless — so
verify delivery rather than assuming it. Full setup, provider guidance,
verification steps, and the outage/rotation runbooks live in
[email-setup.md](email-setup.md).

### Required For

- Login OTP (mandatory second factor, except students/professors with MFA)
- OTP codes (claim registration, forgot password)
- Excuse notifications (request submitted, approved, rejected, bulk)

### Configuration

| Variable              | Check                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `SMTP_HOST`           | Relay hostname. **Leave empty to disable email entirely** — messages are logged instead of sent, and no endpoint fails |
| `SMTP_PORT`           | `587` (STARTTLS) or `465` (implicit SSL)                                                                            |
| `SMTP_USER`           | Set, unless the relay takes no credentials                                                                           |
| `SMTP_PASSWORD`       | Set (not in git)                                                                                                     |
| `SMTP_FROM`           | `noreply@yourdomain.com` or similar. Falls back to `SMTP_USER`, then to `noreply@localhost`                          |
| `SMTP_START_TLS`      | `true` on port 587. Ignored when `SMTP_USE_SSL=true` (STARTTLS is skipped automatically) — set it `false` on 465 for clarity |
| `SMTP_USE_SSL`        | `true` for port 465 only                                                                                             |
| `SMTP_TIMEOUT_SECONDS`| `10` is fine for most relays                                                                                         |

Delivery is best-effort by design: `shared/email.py` logs and returns on any
SMTP error rather than raising, OTP sends run inline and notifications off the
request thread, so a dead relay costs a log line and never a 5xx. A relay that
silently rejects everything looks exactly like a working one — and since login
needs an emailed OTP for most accounts, treat email as an **auth dependency**,
not an extra.

### Verification

Follow [email-setup.md](email-setup.md) §6 — console smoke test, a real
login/recovery OTP, and an `otp_codes` row check — then keep this one-liner
handy:

```bash
fly logs --app attendance-system-api | grep "Email sent to="
```

---

## 8. Frontend Configuration

### Vercel Environment

| Item                        | Check                                      |
| --------------------------- | ------------------------------------------ |
| `PUBLIC_API_URL`            | Set at build time; points to Fly.io API URL |
| `PUBLIC_TURNSTILE_SITE_KEY` | Site key when the captcha is enabled (§3)  |
| Framework preset            | SvelteKit (auto-detected)                  |
| Build command               | Default (`npm run build`)                  |
| Node version                | Matches `engines` in package.json (if set) |

### Type Checking

```bash
cd frontend
npm run check
# Must pass with zero errors
```

### PWA (if enabled)

| Item                        | Check                                          |
| --------------------------- | ---------------------------------------------- |
| `vite-plugin-pwa` installed | `npm list vite-plugin-pwa`                     |
| `manifest.json` present     | In `static/`                                   |
| Service worker registered   | Check browser DevTools                         |
| Icons                       | 192x192 and 512x512 present in `static/icons/` |

### Verification

```bash
# Deploy and check
curl -sf https://attendance-system.vercel.app/ | head -20
# Should return HTML

# Check for CORS errors in browser console
# Check API calls work from frontend
```

---

## 9. First Admin Account

### Seeding the Initial Admin

```sql
-- Connect to production DB
psql "$PGURL"

-- Create the first Super Admin (password should be Argon2id-hashed).
-- The first account is `super_admin`, matching README §9 and the claim flow.
INSERT INTO users (role, email, password_hash, is_active)
VALUES (
    'super_admin',
    'admin@yourdomain.com',
    '$argon2id$v=19$m=65536,t=3,p=4$<salt>$<hash>',  -- generate with argon2
    true
);

-- Or use the claim registration flow:
-- 1. Create the roster/admin account without a password
-- 2. Trigger the CLAIM OTP
-- 3. Complete the claim flow via API
```

### Verification

```bash
# Login as super admin
curl -X POST http://localhost:8000/api/auth/login \
    -H "Content-Type: application/json" \
    -d '{"email":"admin@yourdomain.com","password":"your_password"}'
# Should return JWT tokens

# Access admin endpoint
curl -H "Authorization: Bearer $ADMIN_TOKEN" \
    http://localhost:8000/api/admin/students
# Should return student list (empty initially)
```

---

## 10. Post-Deploy Verification

### Smoke Tests (All Must Pass)

| #   | Test           | Command                             | Expected                        |
| --- | -------------- | ----------------------------------- | ------------------------------- |
| 1   | API health     | `curl https://attendance-system-api.fly.dev/health`   | `{"status":"ok","version":"1.10.0"}` |
| 2   | API docs gated | `curl -s -o /dev/null -w '%{http_code}' https://attendance-system-api.fly.dev/docs` | `404` with `DEBUG=false` |
| 3   | Frontend loads | Open `https://attendance-system.vercel.app`  | Page renders                    |
| 4   | CORS           | Browser console on frontend         | No CORS errors                  |
| 5   | Admin login    | POST `/api/auth/login` with admin creds | JWT returned                    |
| 6   | Student list   | GET `/api/admin/students`           | 200 OK                          |
| 7   | Create student | POST `/api/admin/students`          | 201 Created                     |
| 8   | Create course template | POST `/api/admin/courses`   | 201 Created                     |
| 9   | Create offering       | POST `/api/admin/offerings` | 201 Created                     |
| 10  | Open session          | POST `/api/professor/sessions` | 201 + session code              |
| 11  | Student scan          | POST `/api/student/attendance/scan` | 200 + status                |
| 12  | Backup trigger        | POST `/api/admin/backups`   | 202 Accepted                    |
| 13  | Backup log            | Query `backup_log`          | New entry with `status=completed` |
| 14  | Flood gate live       | 21 rapid `POST /api/auth/login/verify` | Twenty `400`s, then `429` |
| 15  | Proxy header ignored  | Same burst with forged `X-Forwarded-For` from an untrusted network | Same `429` at the same count |
| 16  | Security headers | `curl -sI https://attendance-system.vercel.app/` | CSP + `X-Frame-Options: DENY` + HSTS present |

```bash
# 14 — the verify flood gate fires (garbage grants return 400 fast, but the
# dependency budget is still consumed, so the 21st request trips the gate):
for i in $(seq 1 21); do
  curl -s -o /dev/null -w "%{http_code} " -X POST \
    https://attendance-system-api.fly.dev/api/auth/login/verify \
    -H "Content-Type: application/json" \
    -d '{"otp_token":"x","code":"000000"}'
done; echo
# Expected: twenty 400s, then a 429

# 15 — a forged header from outside the trusted CIDRs must not dodge it:
for i in $(seq 1 21); do
  curl -s -o /dev/null -w "%{http_code} " -X POST \
    https://attendance-system-api.fly.dev/api/auth/login/verify \
    -H "Content-Type: application/json" \
    -H "X-Forwarded-For: 1.2.3.4" \
    -d '{"otp_token":"x","code":"000000"}'
done; echo
# Expected: identical — the 429 lands at the same count, keyed on your IP.
# (Run this from a network OUTSIDE TRUSTED_PROXY_CIDRS; from inside, the
# header is legitimately honoured.)
```

### Performance Baseline

```bash
# Check API response times
curl -w "@curl-timing.txt" -o /dev/null -s https://attendance-system-api.fly.dev/health

# curl-timing.txt format:
# time_total: %{time_total}s
# time_connect: %{time_connect}s
```

---

## Sign-Off

| Role           | Name | Date | Verified |
| -------------- | ---- | ---- | -------- |
| Lead Developer |      |      | [ ]      |
| DevOps         |      |      | [ ]      |
| Project Owner  |      |      | [ ]      |

---

## Related Documents

- [Deployment Workflow](deployment-workflow.md) — step-by-step deployment guide
- [Backup Strategy](backup-strategy.md) — backup pipeline details
- [Email / OTP Delivery](email-setup.md) — SMTP enablement, verification, rotation & outage runbooks
- [Runbooks](../operations/runbooks.md) — operational procedures
- [Monitoring](../operations/monitoring.md) — post-deploy monitoring setup
- [Incident Response](../operations/incident-response.md) — incident playbooks
- [Security Model](../architecture/security-model.md) — threat mitigations
