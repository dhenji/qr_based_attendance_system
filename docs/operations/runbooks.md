# Operations Runbooks

> Each runbook follows the format: **Preconditions** → **Steps** → **Verification**.

---

## Runbook 1: Restore from Backup

**Purpose:** Recover the database from an encrypted backup file. See [backup-strategy.md](../deployment/backup-strategy.md) §5 for the full restore procedure.

### Preconditions

- Access to the backup storage (local volume or S3 bucket)
- `BACKUP_ENCRYPTION_KEY` and `BACKUP_ENCRYPTION_KEY_VERSION` from `.env`
- The backend virtualenv (or any Python environment with `cryptography`) for
  the `backup_cli` decrypt step
- Target Postgres instance running and reachable
- Maintenance window active (no active sessions expected)

### Steps

1. **List available backups:**

   ```bash
   # Local
   ls -lh "$BACKUP_LOCAL_DIR"/

   # S3 (flat keys: $BACKUP_S3_PREFIX/backup_YYYYmmdd_HHMMSS.sql.gz.enc)
   aws s3 ls s3://$BACKUP_S3_BUCKET/$BACKUP_S3_PREFIX/
   ```

2. **Stage the backup file in `./restore/`:**

   ```bash
   mkdir -p ./restore

   # Local
   cp "$BACKUP_LOCAL_DIR/backup_<timestamp>.sql.gz.enc" ./restore/
   cp "$BACKUP_LOCAL_DIR/backup_<timestamp>.sql.gz.enc.sha256" ./restore/

   # S3
   aws s3 cp s3://$BACKUP_S3_BUCKET/$BACKUP_S3_PREFIX/backup_<timestamp>.sql.gz.enc ./restore/
   ```

3. **Decrypt the backup:**

   ```bash
   PYTHONPATH=backend/src backend/.venv/bin/python -m features.system.backup_cli decrypt \
       --in ./restore/backup_<timestamp>.sql.gz.enc \
       --out ./restore/backup_<timestamp>.sql.gz
   ```

   The key is read from `BACKUP_ENCRYPTION_KEY` (or pass `--key`). The
   container authenticates every chunk: a wrong key, a modified file, or a
   truncated file exits non-zero and writes no output.

4. **Verify integrity** (local backend only — the sidecar is the blob name
   plus `.sha256`, and S3 stores the digest in `backup_log.sha256` instead):

   The sidecar stores the blob's basename, so run the check from the download
   directory:

   ```bash
   (cd ./restore && sha256sum -c backup_<timestamp>.sql.gz.enc.sha256)
   ```

5. **Decompress:**

   ```bash
   gunzip ./restore/backup_<timestamp>.sql.gz
   ```

6. **Restore to Postgres** (the payload is `pg_dump -Fc` custom format despite
   the `.sql` name, so use `pg_restore`, not `psql`):

   ```bash
   pg_restore --verbose --clean --no-acl --no-owner \
       -h localhost -p 5432 -U postgres -d attendance_sys \
       ./restore/backup_<timestamp>.sql
   ```

7. **Verify row counts:**

   ```bash
   psql -h localhost -U postgres -d attendance_sys -c "
       SELECT schemaname, relname, n_live_tup
       FROM pg_stat_user_tables
       ORDER BY n_live_tup DESC;
   "
   ```

### Verification

- [ ] All expected tables present (`programs`, `year_levels`, `courses`, `students`, etc.)
- [ ] Row counts match pre-disaster expectations
- [ ] Application starts and `/health` returns `{"status":"ok","version":"1.10.0"}`
- [ ] Spot-check: login works, recent attendance records visible

---

## Runbook 2: Migration Rollback

**Purpose:** Revert a failed or incorrect Alembic migration.

### Preconditions

- Access to the `backend/` directory
- Database backup taken before the migration (mandatory — see migration-strategy.md)
- Alembic history reviewed to identify the target revision

### Steps

1. **Check current migration state:**

   ```bash
   cd backend
   alembic current
   alembic history --verbose
   ```

2. **Roll back one step:**

   ```bash
   cd backend
   alembic downgrade -1
   ```

3. **Roll back to a specific revision:**

   ```bash
   cd backend
   alembic downgrade <revision_id>
   ```

4. **If downgrade fails** (data migration not reversible):

   ```bash
   # Restore from backup instead
   pg_restore --verbose --clean --no-acl --no-owner \
       -h localhost -p 5432 -U postgres -d attendance_sys \
       ./backups/pre_migration.dump
   ```

5. **Re-apply corrected migration:**

   ```bash
   cd backend
   # Fix the migration file, then:
   alembic upgrade head
   ```

### Verification

- [ ] `alembic current` shows the expected revision
- [ ] Affected tables/columns match the pre-migration state
- [ ] Application starts without errors
- [ ] Smoke test: create/read operations on affected features

---

## Runbook 3: Unlock Locked Accounts

**Purpose:** Unlock a user account that has been locked due to failed login attempts.

### Preconditions

- Database access (direct SQL or admin API)
- User identification (email or user ID)

### Steps

1. **Identify the locked user:**

   ```sql
   SELECT id, email, is_locked, locked_at, failed_login_attempts
   FROM users
   WHERE email = 'user@example.com';
   ```

2. **Unlock via SQL:**

   ```sql
   UPDATE users
   SET is_locked = false,
       locked_at = NULL,
       failed_login_attempts = 0
   WHERE email = 'user@example.com';
   ```

3. **Or use the admin API** (audited, reason required — 3–500 chars):

   ```bash
   curl -X POST http://localhost:8000/api/admin/users/{user_id}/lockout/release \
       -H "Authorization: Bearer $ADMIN_TOKEN" \
       -H "Content-Type: application/json" \
       -d '{"reason": "Verified user identity by phone"}'
   ```

   Related routes: `POST …/lockout/reset-counter` (escalation level,
   same body), `POST …/lockout/override` (temporary bypass, adds
   `duration_minutes`), `POST …/lockout/override/revoke` (same body as
   release). `GET …/lockout` returns the status card.

4. **Notify the user** that their account has been unlocked.

### Verification

- [ ] `is_locked` is `false` for the user
- [ ] User can log in successfully
- [ ] `failed_login_attempts` is reset to `0`

---

## Runbook 4: Re-enroll Failed Faces

**Purpose:** Replace a student's face-enrollment record (real 512-d embedding regenerated on upload).

### Preconditions

- Admin access to Student Management (`/admin/students`)
- Three image files (front, left, right) available for upload
- Student not archived (`is_active = true`)

### Steps

1. **Check current enrollment status:**

   ```sql
   SELECT s.id, s.student_id, s.first_name, s.last_name,
          s.face_embedding IS NULL as no_embedding,
          s.face_enrolled_at, s.face_embedding_version
   FROM students s
   WHERE s.student_id = '24-2111';
   ```

2. **Open the enrollment modal** in the admin portal:
   - Route: `/admin/students` → **[Enroll face]** / **[Re-enroll face]**
   - There is no dedicated `/admin/face-enrollment/{id}` page

3. **Upload 3 photos** (front, left, right):
   - The current UI accepts JPG/JPEG/PNG/WebP files
   - Camera capture exists and the server now runs the six biometric quality
     gates (brightness, face size, single face, centering, sharpness, eyes-open)
     via `shared/face_quality.py`; failures return `invalid_image`,
     `no_face_detected`, `multiple_faces`, or `quality_too_low`

4. **Server stores the enrollment:**
   - It generates a real 512-d FACEEMB1 embedding (MobileFaceNet ONNX, landmark fallback)
   - The embedding is AES-256-GCM encrypted with the active face-embedding
     key (legacy `FACE_EMBEDDING_ENCRYPTION_KEY` or
     `FACE_EMBEDDING_ENCRYPTION_KEYS` with
     `FACE_EMBEDDING_ENCRYPTION_KEY_VERSION`) and stored as a `FACEENC1`
     envelope in `students.face_embedding` (BYTEA) — never plaintext
   - `face_embedding_version` is incremented and `face_enrolled_at` updated

   If enrollment returns 503 `face_embedding_unavailable`, check the
   face-embedding key/keyring configuration (`FACE_EMBEDDING_ENCRYPTION_KEYS`
   or legacy `FACE_EMBEDDING_ENCRYPTION_KEY`, active key version) and inspect
   logs. Do **not** clear the row or ask the student to re-enroll until the key
   issue is ruled out.

5. **If re-enrollment is for a different student** (replace old enrollment):
   - The new embedding supersedes the old blob
   - Version bump makes the client pull the new blob on next login; it is not
     used for matching

### Verification

- [ ] `face_embedding` is NOT NULL and starts with the `FACEENC1` envelope header (a legacy `FACEEMB1` row is readable during rollout but should be backfilled via Runbook 8)
- [ ] `face_enrolled_at` reflects the new upload time
- [ ] `face_embedding_version` is incremented
- [ ] Student can complete the scan flow (session code → ID confirmation → liveness)
- [ ] Student's device can pull the versioned blob on next login; it is not used for matching

---

## Runbook 5: Clear Stuck Sync Queue

**Purpose:** Resolve items stuck in `pending` state in the `sync_queue` table. The
queue is reconciled by `POST /api/admin/system/sync/flush`: it reads every
`pending` row, marks it `done` when the named `attendance_records` row matches,
and otherwise marks it `failed` with `retry_count` incremented. Nothing in the
codebase ever writes `processing`, and `failed` rows are terminal — no worker
retries them — so the states worth inspecting are `pending` and `failed`.

### Preconditions

- Database access
- Understanding of why the sync failed (check application logs)
- Network connectivity to the server confirmed (if the issue was transient)

### Steps

1. **Inspect stuck items:**

   ```sql
   SELECT id, status, retry_count, created_at, updated_at,
          record_data->>'student_id' as student_id
   FROM sync_queue
   WHERE status = 'pending'
   ORDER BY created_at ASC;
   ```

2. **Check the age of the oldest pending rows** (a healthy flush drains them
   immediately; anything older than a few minutes means the flush has not run):

   ```sql
   SELECT id, status, retry_count, created_at, updated_at
   FROM sync_queue
   WHERE status = 'pending'
     AND updated_at < NOW() - INTERVAL '5 minutes';
   ```

3. **Retry them through the application** (this is the supported path — it
   re-checks each row against `attendance_records` and writes the audit entry):

   ```bash
   curl -X POST http://localhost:8000/api/admin/system/sync/flush \
       -H "Authorization: Bearer $ADMIN_TOKEN"
   ```

4. **Inspect failed rows** (terminal failures — the scan they describe could
   not be reconciled, e.g. the attendance row was reviewed or removed):

   ```sql
   SELECT id, retry_count, record_data
   FROM sync_queue
   WHERE status = 'failed'
   ORDER BY updated_at DESC;
   ```

   Deleting a failed row only silences the client's pending count; investigate
   the referenced `attendance_records` id first.

5. **If the entire queue is stuck** (the flush endpoint is returning
   `maintenance_busy`), wait for the other exclusive job (backup / risk batch)
   to finish and retry the flush. A manual `UPDATE` is a last resort:

   ```sql
   UPDATE sync_queue
   SET status = 'pending', retry_count = 0
   WHERE status = 'failed';
   ```

6. **Trigger a manual sync processing cycle:** `POST /api/admin/system/sync/flush`
   is the only supported trigger (there is no background sync worker).

### Verification

- [ ] No `pending` rows older than the flush interval
- [ ] The flush run succeeds (`POST /api/admin/system/sync/flush` returns without error)
- [ ] Rows the run could not reconcile are `failed` with a bumped `retry_count`
- [ ] Student devices show updated sync status (pending count decreases)

---

## Runbook 6: Rotate Backup Encryption Key

**Purpose:** Rotate the AES-256-GCM encryption key used for backup files without losing access to old backups.

### Preconditions

- Current `BACKUP_ENCRYPTION_KEY` and `BACKUP_ENCRYPTION_KEY_VERSION` from `.env`
- Access to backup storage
- The backend virtualenv (or any Python environment with `cryptography`) for
  the `backup_cli` decrypt/encrypt steps
- `openssl` only if you use it to generate the new key (step 1); it is not
  part of the backup pipeline
- Downtime window for re-encrypting old backups (optional)

### Steps

1. **Generate a new key:**

   ```bash
   openssl rand -base64 32
   ```

2. **Update `.env` with the new key:**

   ```bash
   BACKUP_ENCRYPTION_KEY=<new_key_base64>
   BACKUP_ENCRYPTION_KEY_VERSION=<current_version + 1>
   ```

3. **Restart the application** to pick up the new env vars.

4. **Verify the new key works** by creating a test backup:

   ```bash
   # Trigger a backup via API or manually
   curl -X POST http://localhost:8000/api/admin/backups \
       -H "Authorization: Bearer $ADMIN_TOKEN"
   ```

5. **Re-encrypt old backups** (optional, to retire the old key):

   ```bash
   OLD_KEY="old_key_base64"
   NEW_KEY="new_key_base64"

   # Decrypt with the old key
   BACKUP_ENCRYPTION_KEY="$OLD_KEY" PYTHONPATH=backend/src backend/.venv/bin/python \
       -m features.system.backup_cli decrypt \
       --in ./backups/old_backup.enc \
       --out /tmp/backup.sql.gz

   # Re-encrypt with the new key
   BACKUP_ENCRYPTION_KEY="$NEW_KEY" PYTHONPATH=backend/src backend/.venv/bin/python \
       -m features.system.backup_cli encrypt \
       --in /tmp/backup.sql.gz \
       --out ./backups/old_backup_v2.enc

   # Clean up the plaintext intermediate
   rm /tmp/backup.sql.gz
   ```

   The decrypt step authenticates every chunk before replacing the
   destination, so a mismatched key stops the rotation instead of producing an
   unusable copy.

6. **Update `backup_log` if re-encrypting** (optional). Re-encryption changes
   the bytes, so the stored digest and size must be refreshed too:

   ```bash
   sha256sum ./backups/old_backup_v2.enc
   stat -c %s ./backups/old_backup_v2.enc
   ```

   ```sql
   UPDATE backup_log
   SET encryption_key_version = <new_version>,
       filename = REPLACE(filename, '.enc', '_v2.enc'),
       sha256 = '<new_sha256>',
       size_bytes = <new_size_bytes>
   WHERE encryption_key_version = <old_version>;
   ```

   Regenerate (or delete) the local `.sha256` sidecar for the re-encrypted
   file; the old sidecar still describes the old blob. Run the `UPDATE` only
   after **every** blob at `<old_version>` has been re-encrypted — it rewrites
   all of them in one statement.

7. **Test restore** with the new key on a staging database.

### Verification

- [ ] New backup created successfully with new key version
- [ ] New backup decrypts with the new key (`backup_cli decrypt --in <file>.enc --out /tmp/restore-check.sql.gz` succeeds; delete the output afterwards)
- [ ] Old backups (if not re-encrypted) still decrypt with the old key
- [ ] `backup_log` reflects correct `encryption_key_version` for new entries
- [ ] Restore test on staging succeeds

---

## Runbook 7: Email Delivery Down

**Purpose:** Restore outbound email (OTP codes + excuse notifications). Email
is a hard dependency: without it, non-MFA users cannot log in, register, or
recover passwords, and the API reports success while every send fails. Full
setup and troubleshooting detail: [email-setup.md](../deployment/email-setup.md) §9.

### Preconditions

- `flyctl` authenticated (or shell access to the host) and app-log access
- `SMTP_*` values known (`fly secrets list`)
- A personal mailbox for test deliveries
- Awareness that MFA-enabled students/professors can still sign in; admins and
  everyone else cannot until the relay is fixed

### Steps

1. **Confirm the outage** — the API cannot tell you; the log can:

   ```bash
   fly logs --app attendance-system-api | grep -E \
       "Email (sent to|delivery failed|dispatch failed)|SMTP_HOST unset|DEBUG email"
   ```

   `SMTP_HOST unset` and `DEBUG email` are configuration states;
   `Email delivery failed …: <error>` is a delivery failure.

2. **Separate app from relay** — run the console smoke test
   ([email-setup.md](../deployment/email-setup.md) §6.1). It uses the deployed
   environment and bypasses users entirely.

3. **Credential failures (535 / auth)** — rotate the password/SMTP key per
   [email-setup.md](../deployment/email-setup.md) §8.

4. **Relay outage or account suspension** — check the provider's status page,
   then switch relays if needed: create a new relay account and point the
   deployment at it with `fly secrets set` (rolling restart; verify with §6 of
   the guide).

5. **Do not enable `DEBUG=true` to expose codes in logs** as a routine
   workaround — it writes OTPs to the application log. If used as a declared
   emergency measure, revert it immediately.

6. **Record the incident** — window, cause, and which users were blocked (the
   log names each recipient address).

### Verification

- [ ] Console smoke test prints `sent: True`.
- [ ] A real login OTP lands in an inbox.
- [ ] `fly logs` shows no `Email delivery failed` over five minutes of normal
      traffic.
- [ ] Affected users notified to retry (resending is safe).

---

## Runbook 8: Backfill Face Embedding Encryption

**Purpose:** Convert legacy plaintext `FACEEMB1` rows in `students.face_embedding`
to encrypted `FACEENC1` envelopes after deploying encryption-aware code, and
verify that no plaintext rows remain.

### Preconditions

- Encryption-aware backend deployed; `DEBUG=false` already fails boot if no
  usable single key or active keyring entry is configured
- The active `FACE_EMBEDDING_ENCRYPTION_KEY_VERSION` and its key match the
  running API (from `FACE_EMBEDDING_ENCRYPTION_KEYS` when configured, otherwise
  from the legacy `FACE_EMBEDDING_ENCRYPTION_KEY`)
- Database backed up (the backfill is idempotent, but a pre-change backup is
  prudent)
- Do not change key material for an existing version; after keyring setup,
  retain each version until all stored rows and backup-restore requirements are
  handled (see Runbook 9)

### Steps

1. **Inspect how many plaintext rows remain (read-only):**

   ```bash
   cd backend
   PYTHONPATH=src .venv/bin/python -m features.face_enrollment.backfill_cli --verify-only
   ```

   Exit code `0` means `plaintext_remaining=0`; non-zero means legacy plaintext
   rows still need conversion. `--verify-only` is a read-only plaintext count;
   the normal backfill run below additionally validates already-encrypted rows
   with the configured key and aborts on a tampered/unsupported row.

2. **Run the backfill with the production environment loaded:**

   ```bash
   cd backend
   # ensure the shell loads the same face-embedding key/keyring,
   # active FACE_EMBEDDING_ENCRYPTION_KEY_VERSION, and DATABASE_URL as the API
   PYTHONPATH=src .venv/bin/python -m features.face_enrollment.backfill_cli
   ```

   The CLI processes non-null rows in id-ordered batches, skips already-
   encrypted rows after validating them, preserves `face_embedding_version`,
   and aborts a batch before partial updates when it encounters an unsupported
   or tampered row. It is safe to re-run until it exits `0`.

3. **Verify zero plaintext remains:**

   ```bash
   PYTHONPATH=src .venv/bin/python -m features.face_enrollment.backfill_cli --verify-only
   ```

4. **If the CLI aborts on a bad row:** do not delete/overwrite the row or tell
   the student to re-enroll. Capture the CLI error, inspect the API logs, and
   confirm the configured keyring contains the envelope version and that an
   active write version is configured. A tampered or transplant-check failure
   is an operational incident; restore from backup if corruption is confirmed.

### Verification

- [ ] `--verify-only` exits `0` with `plaintext_remaining=0`
- [ ] A normal backfill run reports zero plaintext rows remaining and leaves
      `face_embedding_version` unchanged
- [ ] A student pull (`GET /api/student/me/face-embedding`) and a scan succeed
      with the backfilled rows
- [ ] API logs show no `face_embedding_unavailable` decrypt errors

### Key-loss note

A row cannot be decrypted if its key version is absent from the configured
keyring. Preserve retired keys in restricted secret storage for the lifetime of
backups containing those rows, or restore such a backup to staging with its old
key and rewrap it before serving traffic. Losing the only copy of a key makes
its ciphertext unrecoverable; face re-enrollment is not a substitute for a
verified database recovery plan. Protect every key like
`BACKUP_ENCRYPTION_KEY`.

---

## Runbook 9: Rotate Face-Embedding Encryption Keys

**Purpose:** Rewrap existing `FACEENC1` rows under a new active AES-256-GCM key
without changing enrolled embeddings, student cache versions, or database
schema. The CLI authenticates each row with its recorded key version and uses
the existing student-ID AAD when it writes a fresh envelope.

### Preconditions

- Deploy keyring-capable code to every API instance before changing the active
  version. A non-empty `FACE_EMBEDDING_ENCRYPTION_KEYS` JSON map is
  authoritative; `FACE_EMBEDDING_ENCRYPTION_KEY` remains the compatibility path
  when the keyring is unset or blank.
- Back up the database and verify the backup before rotation.
- Convert any legacy plaintext rows first using Runbook 8.
- Key values are base64-encoded 32-byte secrets; never put real key material in
  shell history or source control.
- Before switching the active version or rewrapping, confirm the active version
  exists in the keyring and all API instances use the same keyring and
  `DATABASE_URL`.

### Steps

1. **Deploy keyring-capable code with the existing key still active.** For
   example, the secret manager may provide a value shaped like this (use actual
   secret values only in the secret manager):

   ```text
   FACE_EMBEDDING_ENCRYPTION_KEYS={"1":"<base64-key-v1>"}
   FACE_EMBEDDING_ENCRYPTION_KEY_VERSION=1
   ```

   Keep the legacy single-key setting during a rolling code upgrade so older
   application instances continue to read and write version 1.

2. **Add the new key to every instance's keyring, but keep version 1 active.**
   Roll the configuration across all keyring-capable API instances:

   ```text
   FACE_EMBEDDING_ENCRYPTION_KEYS={"1":"<base64-key-v1>","2":"<base64-key-v2>"}
   FACE_EMBEDDING_ENCRYPTION_KEY_VERSION=1
   ```

   All instances still write version 1, but are now able to read both versions.
   Do not proceed until every instance has this keyring.

3. **Switch the active write version to 2** across the API fleet while keeping
   both keys in the ring. During this rollout, instances configured with active
   version 1 and those configured with active version 2 can both read either
   version. Wait until every instance reports the new configuration before
   starting the rewrap.

4. **Rewrap old-version rows** using the same environment and database as the
   API. Run from `backend/`:

   ```bash
   PYTHONPATH=src .venv/bin/python -m features.face_enrollment.rotation_cli \
     --batch-size 100
   ```

   The CLI authenticates each envelope before writing, commits in bounded
   batches, uses compare-and-swap updates so a concurrent enrollment or revoke
   is not overwritten, preserves `face_embedding_version`, and can be safely
   rerun after interruption. If a batch fails, retain all keys and fix the
   reported configuration/data issue before retrying. It refuses to rotate
   plaintext rows; run the existing backfill first.

5. **Verify all stored rows** with the same keyring:

   ```bash
   PYTHONPATH=src .venv/bin/python -m features.face_enrollment.rotation_cli \
     --verify-only
   ```

   Exit code `0` means all encrypted rows authenticate and use the active key
   version, with `plaintext_remaining=0`. The output reports counts by key
   version. Missing historical keys, tampering, or unsupported formats fail
   closed and return non-zero without overwriting the offending row.

6. **Clear process-local ciphertext caches before removing the old key.** After
   successful verification, restart all API instances while both versions are
   still configured. This clears the five-minute face-embedding cache, which
   may still contain envelopes read before rewrap.

7. **Retire the old key from API runtime configuration** only after all stored
   rows use the active version and the cache-clearing restart is complete. Keep
   the retired key in restricted archival storage for retained database backups
   that contain old-version embeddings. When restoring such a backup, configure
   the required historical keys in the keyring in staging, restore, run this
   rotation CLI toward the current active version, verify, then promote the
   restored DB.

### Verification

- [ ] Every API instance runs keyring-capable code before active-version change
- [ ] `rotation_cli --verify-only` exits `0`; output contains no non-active key
      versions and `plaintext_remaining=0`
- [ ] Existing scans and student embedding pulls succeed after rewrap
- [ ] `face_embedding_version` is unchanged by key rotation
- [ ] Backup restoration guidance and retired-key retention are followed

### Security notes

- Never reuse a key version for different key material.
- Keep the old key available to API instances until rewrap and cache clearing
  are complete; remove it from runtime only after verification.
- Rotation protects the current database after rewrap. It cannot revoke
  ciphertext copies already obtained together with a compromised old key.
