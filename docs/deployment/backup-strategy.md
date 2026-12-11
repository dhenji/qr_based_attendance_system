# Backup Strategy

> **Decisions covered:** D39

## 1. Overview

Backups are **full database dumps of every table** — nothing excluded by default
(D39). The pipeline produces compressed, encrypted backups with full audit logging
and automated retention pruning.

Key properties:

- Format: `pg_dump` custom format (`-Fc`), gzip-compressed, AES-256-GCM encrypted.
- Storage: local volume (dev) / S3-compatible (prod) via `BACKUP_STORAGE_TYPE`.
- Retention: last **30 daily** + **12 monthly** backups.
- All backups logged in `backup_log` table.
- Encryption key managed via environment variable with key-version tracking.

> **Known defect (code):** the encryption stage runs
> `openssl enc -aes-256-gcm`, which OpenSSL 3.x rejects with
> `AEAD ciphers not supported` (`enc` does not implement AEAD modes). On such a
> toolchain every backup run ends `failed` with the OpenSSL stderr on the log
> row. The documentation above describes the cipher the code actually invokes;
> the fix belongs in `backend/src/features/system/service.py`, not here.

---

## 2. Scope

### 2.1 Included Tables (Default)

**Every table** in the database is included:

| Schema            | Tables                                                      |
| ----------------- | ----------------------------------------------------------- |
| auth              | `users`, `otp_codes`                                        |
| student           | `students`                                                  |
| professor         | `professors`                                                |
| course            | `courses`, `course_offerings`                               |
| program           | `programs`, `year_levels`                                   |
| enrollment        | `enrollments`                                               |
| course_professor  | `course_professors`                                         |
| session           | `sessions`                                                  |
| attendance        | `attendance_records`                                        |
| excuse            | `excuse_requests`                                           |
| analytics         | `student_risk_scores`, `student_risk_scores_staging`        |
| sync              | `sync_queue`                                                |
| system            | `backup_log`, `app_settings`, `audit_logs`, `mfa_backup_codes`, `attendance_attempt_counters` |
| course            | `offering_components`                                       |

### 2.2 Optional Exclusion

An opt-in flag may skip the ephemeral `otp_codes` table (OTP codes are
short-lived and non-critical for restore). This is NOT the default — operators
must explicitly enable it:

```bash
BACKUP_EXCLUDE_OTP_CODES=true   # default: false (include everything)
```

---

## 3. Pipeline

### 3.1 Steps

```
1. pg_dump -Fc → gzip → AES-256-GCM encrypt
2. Upload to storage backend (local / S3)
3. Insert record into backup_log
4. Prune old backups per retention policy
```

### 3.2 Detailed Flow

```
Trigger (scheduled or manual)
    │
    ▼
┌──────────────────────────────────────────────────────┐
│ Step 1: Dump & Compress                               │
│                                                       │
│   pg_dump -Fc --no-owner --no-privileges             │
│     -d $LIBPQ_DATABASE_URL                           │
│     [--exclude-table-data=otp_codes]  (if opt-in)    │
│     > backup.dump                                    │
│   gzip -6 -c < backup.dump > backup.dump.gz          │
│                                                       │
│   The service converts the SQLAlchemy URL itself      │
│   (libpq_url(): strips +asyncpg) before calling       │
│   pg_dump; there is no shell step to do it.           │
└────────────────────┬─────────────────────────────────┘
                     │
                     ▼
┌──────────────────────────────────────────────────────┐
│ Step 2: Encrypt                                      │
│                                                       │
│   openssl enc -aes-256-gcm -salt -pbkdf2            │
│     -in  backup.dump.gz                              │
│     -out backup_20260825_020000.sql.gz.enc           │
│     -pass env:BACKUP_ENCRYPTION_KEY                  │
│                                                       │
│   Stages run as separate subprocesses over files in  │
│   one per-run temp dir — no stage pipes into the     │
│   next, so a large dump is never buffered in memory. │
└────────────────────┬─────────────────────────────────┘
                     │
                     ▼
┌──────────────────────────────────────────────────────┐
│ Step 3: Compute Integrity Hash                       │
│                                                       │
│   sha256sum backup_20260825_020000.sql.gz.enc        │
│                                                       │
│   The digest is stored on backup_log.sha256 and       │
│   written to a local sidecar whose name is the blob   │
│   name plus .sha256:                                  │
│     backup_20260825_020000.sql.gz.enc.sha256         │
└────────────────────┬─────────────────────────────────┘
                     │
                     ▼
┌──────────────────────────────────────────────────────┐
│ Step 4: Upload                                       │
│                                                       │
│   IF BACKUP_STORAGE_TYPE = 'local':                  │
│     copy .enc + .sha256 sidecar → $BACKUP_LOCAL_DIR/ │
│     (blob mode 0600)                                 │
│                                                       │
│   IF BACKUP_STORAGE_TYPE = 's3':                     │
│     put one object, flat under the prefix:           │
│       s3://$BACKUP_S3_BUCKET/$BACKUP_S3_PREFIX/      │
│         backup_20260825_020000.sql.gz.enc            │
│     No sidecar is uploaded; the digest lives in      │
│     the backup_log row.                              │
└────────────────────┬─────────────────────────────────┘
                     │
                     ▼
┌──────────────────────────────────────────────────────┐
│ Step 5: Audit Log                                    │
│                                                       │
│   INSERT INTO backup_log (                           │
│     filename, kind, size_bytes, sha256,              │
│     storage_backend, encryption_key_version,         │
│     started_at, finished_at, status                  │
│   ) VALUES (...)                                     │
│                                                       │
│   kind = 'full' (default) | 'analytics'              │
│   status = 'started' | 'completed' | 'failed'              │
└────────────────────┬─────────────────────────────────┘
                     │
                     ▼
┌──────────────────────────────────────────────────────┐
│ Step 6: Retention Prune                              │
│                                                       │
│   Delete backups older than:                         │
│     - 30 days for daily backups                      │
│     - 12 months for monthly backups                  │
│                                                       │
│   Monthly backup = first backup of each month        │
│   (retained for 12 months regardless of daily count) │
│                                                       │
│   Prune logic:                                       │
│     1. Delete all daily backups > 30 days old        │
│     2. Keep first-of-month backups for 12 months     │
│     3. Delete monthly backups > 12 months old        │
│     4. NEVER delete if total remaining < 2           │
│                                                       │
│   Local: rm files                                    │
│   S3: delete each blob key (keys are flat)           │
└──────────────────────────────────────────────────────┘
```

### 3.3 Environment Variables

All variables from **Section 8 of the plan** (see the
[target schema](../design/database-er.md) and
[migration strategy](../architecture/migration-strategy.md)):

```bash
# Storage
BACKUP_STORAGE_TYPE=local          # local | s3
BACKUP_LOCAL_DIR=./backups

# S3 (only if BACKUP_STORAGE_TYPE=s3)
BACKUP_S3_BUCKET=
BACKUP_S3_ENDPOINT=
BACKUP_S3_PREFIX=backups/

# Encryption
BACKUP_ENCRYPTION_KEY=             # openssl rand -base64 32
BACKUP_ENCRYPTION_KEY_VERSION=1

# Retention
BACKUP_RETENTION_DAILY=30
BACKUP_RETENTION_MONTHLY=12

# Optional exclusion
BACKUP_EXCLUDE_OTP_CODES=false     # set true to skip otp_codes table
```

---

## 4. Backup Log Schema

```sql
CREATE TABLE backup_log (
    id                   SERIAL PRIMARY KEY,
    filename             VARCHAR NOT NULL,
    kind                 VARCHAR NOT NULL CHECK (kind IN ('full', 'analytics')),
    size_bytes           BIGINT NOT NULL,
    sha256               VARCHAR NOT NULL,
    storage_backend      VARCHAR NOT NULL CHECK (storage_backend IN ('local', 's3')),
    encryption_key_version INT NOT NULL,
    started_at           TIMESTAMPTZ NOT NULL,
    finished_at          TIMESTAMPTZ NULL,
    status               VARCHAR NOT NULL CHECK (status IN ('started', 'completed', 'failed')),
    error                TEXT NULL
);
```

---

## 5. Restore Runbook

### 5.1 Prerequisites

- Access to the encryption key (`BACKUP_ENCRYPTION_KEY`).
- Access to the storage backend (local filesystem or S3 credentials).
- A running PostgreSQL instance (restore is **destructive** — use a fresh or
  staging database).
- `pg_restore` installed (same major version as target DB).

### 5.2 Restore Steps

```
1. DOWNLOAD backup from storage
   Local: copy from $BACKUP_LOCAL_DIR/
   S3: aws s3 cp s3://$BACKUP_S3_BUCKET/$BACKUP_S3_PREFIX/backup_20260825_020000.sql.gz.enc .

2. VERIFY integrity (optional but recommended)
   Local: sha256sum -c backup_20260825_020000.sql.gz.enc.sha256
     Expected: backup_20260825_020000.sql.gz.enc: OK
   S3: the sidecar is not uploaded — compare `sha256sum` output with the
     `sha256` column of the matching backup_log row.

3. DECRYPT
   openssl enc -aes-256-gcm -d -salt -pbkdf2 \
     -in  backup_20260825_020000.sql.gz.enc \
     -out backup.sql.gz \
     -pass env:BACKUP_ENCRYPTION_KEY

4. DECOMPRESS
   gunzip backup.sql.gz
   Output: backup.sql

   The dump inside is pg_dump custom format (-Fc) despite the .sql suffix;
   restore it with pg_restore, not psql.

5. RESTORE (staging-first rule)
   pg_restore -d $LIBPQ_DATABASE_URL \
     --no-owner --no-privileges \
     --clean --if-exists \
     backup.sql

   $LIBPQ_DATABASE_URL is the SQLAlchemy URL with `+asyncpg` stripped
   (`postgresql+asyncpg://…` → `postgresql://…`); pg_restore rejects the
   driver suffix just like pg_dump does.

   WARNING: --clean drops objects before recreating. For production:
     - Restore to a STAGING database first
     - Verify data integrity
     - Then promote to production (swap connection strings or pg_dump/restore again)

6. VERIFY
   - Check row counts for critical tables
   - Run application health check
   - Verify no orphaned FKs:
     SELECT COUNT(*) FROM pg_constraint WHERE NOT convalidated;
```

### 5.3 Staging-First Rule

**Never restore directly to production.** The recommended flow:

```
Production DB ──backup──▶ Encrypted Backup
                              │
                              ▼
                     Staging DB (restore here)
                              │
                              ▼
                     Verify (row counts, app health, FK integrity)
                              │
                              ▼
                     If OK → promote to production
                     If NOT → investigate, do NOT promote
```

---

## 6. Analytics Export

A separate, lighter-weight export for non-disaster-recovery purposes:

```
POST /admin/analytics/export
Body: {
  "format": "csv",
  "filters": {
    "program_id": 1,
    "year_level": 2,
    "semester": "1st_sem",
    "course_ids": [7, 12],
    "date_from": "2026-01-01",
    "date_to": "2026-08-25"
  }
}
```

| Property  | Value                                                      |
| --------- | ---------------------------------------------------------- |
| Content   | Aggregated attendance data (no raw PII beyond student IDs) |
| Format    | CSV only (PDF is rejected with 422 `validation_error`)     |
| Storage   | Same backend as backups (`ATTACHMENTS_STORAGE_TYPE`)       |
| Logged    | Yes — `backup_log.kind = 'analytics'`                      |
| Retention | Same as backups (30D daily, 12M monthly)                   |

---

## 7. Security Considerations

| Concern        | Mitigation                                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Key compromise | `BACKUP_ENCRYPTION_KEY_VERSION` tracks key rotation; old backups remain decryptable with old keys if key is rotated. Store previous keys securely. |
| Key in env     | Key is loaded from environment variable, never hardcoded. In prod, use a secrets manager (Vault, AWS Secrets Manager, etc.).                       |
| Transport      | S3 transfers use HTTPS. Local files stay on encrypted volumes.                                                                                     |
| Access control | Backup files should have `600` permissions (owner-only). S3 bucket policy restricts to admin IAM roles.                                            |
| Integrity      | SHA-256 digest (local sidecar `….sql.gz.enc.sha256`, or `backup_log.sha256` for S3) verifies the encrypted blob hasn't been tampered with. Check on download before decrypt. |

---

## 8. Monitoring

| Metric              | Alert Threshold                  | Action                          |
| ------------------- | -------------------------------- | ------------------------------- |
| Backup freshness    | No completed backup in 25 hours | Investigate cron job / pipeline |
| Backup size delta   | > 50% change from previous day   | Verify data or schema change    |
| Backup duration     | > 10 minutes for < 1 GB DB       | Investigate I/O or DB locks     |
| Prune failures      | Any delete error                 | Manual cleanup required         |
| Encryption failures | Any openssl error                | Key rotation may be needed      |

---

## 9. Cross-References

| Topic                 | Document                                         |
| --------------------- | ------------------------------------------------ |
| Database schema       | [database-er.md](../design/database-er.md)       |
| Security model        | [security-model.md](../architecture/security-model.md) |
| Wireframes: backup UI | [wireframes.md](../design/wireframes.md) (section 4.10) |
| API: backup endpoints | [api-contracts.md](../architecture/api-contracts.md) |
| Environment variables | `backend/.env.example`                           |
| Deployment workflow   | [deployment-workflow.md](deployment-workflow.md) |
| Operations runbooks   | [runbooks.md](../operations/runbooks.md)         |
