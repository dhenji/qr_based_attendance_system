# Admin Manual

> QR-Based Attendance System — Administrator Guide
>
> Covers: Program setup, CSV imports, professor assignment (incl. mid-term replacement per [D7–D9](../project/decision-log.md)), analytics reading guide (compliance vs participation), academic structure updates, backup/restore.
>
> **Glossary**: All italicized terms are defined in the [Glossary](../project/glossary.md).
>
> **Routes** match the [Wireframes](../design/wireframes.md) screen map.

---

## Table of Contents

1. [Getting Started](#1-getting-started)
2. [Program Management](#2-program-management)
3. [Student & Professor Import](#3-student--professor-import)
4. [Professor Assignment](#4-professor-assignment)
5. [Analytics & Reports](#5-analytics--reports)
6. [Academic Structure Updates](#6-academic-structure-updates)
7. [Backup & Restore](#7-backup--restore)
8. [Other Admin Screens](#8-other-admin-screens)

---

## 1. Getting Started

### 1.1 Accessing the Admin Portal

1. Navigate to the application URL (e.g., `https://attendance.university.edu`)
2. Click **Login** and enter your admin credentials
3. If MFA is enabled, complete the [MFA Verification](../project/glossary.md#mfa-verification) step
4. You will land on the **Admin Dashboard** ([`/admin/dashboard`](../design/wireframes.md#41-admin-dashboard---admindashboard))

### 1.2 Dashboard Overview

[FIG: Admin Dashboard showing KPI cards (Students, Professors, Programs, Rate), Today's Activity, Quick Actions (Import, Backup), Recent Scans feed]

The dashboard provides:

- **KPI Cards**: Total _students_, _professors_, _programs_, and average compliance _rate_
- **Today's Activity**: Active sessions, total scans, pending offline syncs
- **Quick Actions**: [📥 Import] opens CSV Import; [💾 Backup] triggers a full backup
- **Recent Scans**: Last 10 scan events with status indicators

---

## 2. Program Management

The **Program Management** suite replaces the legacy Course Management. It implements the _Program → Year Level → Course_ hierarchy ([D1](../project/decision-log.md)).

### 2.1 Programs List — `/admin/programs`

[FIG: Programs List table with columns Code, Name, Years, Terms, Courses, Status; [+Add Program] button; search and status filter; Archive action]

**Actions**:

- **[+Add Program]**: Opens a modal to create a new _program_ (code, name, description, total years)
- **Click row** → navigates to [Program Detail](#22-program-detail---adminprogramsid)
- **[Archive]**: Soft-deletes the program (sets `is_active=false`)

### 2.2 Program Detail — `/admin/programs/{id}`

[FIG: Program Detail header with code/name/years; Year Level tabs with term chips (editable via modal), course counts, [View Courses] links; [+Add Year] button]

**Year Level Management**:

- Each _year level_ owns its own _term structure_ ([D3](../project/decision-log.md)) — e.g., BSCS Year 3 has three terms (1st Sem, 2nd Sem, Midyear)
- **[Manage Terms]**: Opens a modal to add/remove term rows and rename their display names. A saved term code is an identity key for offerings and cannot be renamed; add a new term instead. Terms are stored in `year_levels.term_structure` JSONB
- **[View Courses]** → navigates to [Year-Level Courses](#23-year-level-courses---adminprogramspidyidcourses)
- **[+Add Year]**: Creates a new year level under this program

### 2.3 Year-Level Courses — `/admin/programs/{pid}/years/{yid}/courses`

[FIG: Course table with Code, Name, Units, Schedule, Students; [+Add Course] button; term chips shown at top]

**Create Course (Template)** ([D4](../project/decision-log.md)):

A _course_ is a reusable template — a subject definition with no schedule, classroom, or program attached.

| Field                 | Description                              |
| --------------------- | ---------------------------------------- |
| `course_code`         | Unique code (e.g., `CS101`)              |
| `course_name`         | Full name (e.g., Software Engineering)   |
| `units`               | Credit units — required scheduled meeting hours per week (D79) |
| `session_duration_hours` | Default session length: attendance window budget + fallback session length (e.g., 1.5) |

**Create Course Offering** (per program / year level / semester):

An _offering_ is a specific instance of a course for a program, year level, and semester. Create one offering per cohort the course spans.

| Field                                                | Description                              |
| ---------------------------------------------------- | ---------------------------------------- |
| `program`                                            | Target _program_ (e.g., BSCS)            |
| `year_level`                                         | Target _year level_ (e.g., Year 2)       |
| `semester`                                           | Term (e.g., 1st Sem)                     |
| `academic_year`                                      | Academic year (e.g., 2025–2026)          |
| `sessions_per_week`                                  | Meetings per week — counted automatically, one per meeting day (D80) |
| `semester_weeks`                                     | Read-only — the term's session length (set per term in _Manage Terms_, D86) |
| `schedule_days`                                      | Pattern (e.g., `MWF`, `TTH`)             |
| `schedule_start_time` / `schedule_end_time`          | Class times                              |
| `classroom_name` / `classroom_lat` / `classroom_lng` | Default _geofence_ center                |
| `default_present_window_minutes`                     | Default _present window_ (default 5)     |
| `default_late_window_minutes`                        | Default _late window_ (default 10)       |

> **Note**: A _course_ template can span multiple programs/year levels ([D6](../project/decision-log.md)). Create a separate _offering_ for each program/year/semester combination, each with its own schedule and classroom.
>
> **Weekly-hours requirement** ([D79](../project/decision-log.md), reshapes per [D81](../project/decision-log.md)): the course's `units` are the required scheduled meeting hours per week across all meetings. New offerings and added meetings must land on the total (or converge toward it); plain meeting edits reshape freely so multi-step changes can pass through a mismatched total, with the over/short panels tracking back to exact. A 3-unit course holds Mon 07:00–08:30 + Tue 13:00–14:30 (3.0h) but a fresh 3.5h or 1.5h schedule is rejected (over/short). The create forms and the offering detail page show the requirement, scheduled, and over/short hours live.
>
> **Already offered, but no row in sight?** One offering covers a course + program + term + academic year regardless of year level, so the existing instance may belong to a different year level than the one filtered. Follow the "Open offering" link in the message, or clear the year filter to reveal it.

### 2.4 Course Detail — `/admin/courses/{cid}`

[FIG: Course Detail with four tabs: Overview, Professors, Enrolled Students, Settings]

#### Overview Tab

Shows template metadata (units, default session length). _Offering_ details (schedule, classroom GPS, weeks, default windows) are shown on the _offering_ overview.

#### Professors Tab (Assignment & History)

[FIG: Professors tab showing Primary and Assistant assignments with effective_from/to dates, semester, assigned_by, history log; [+Assign Professor] button]

**Assignment Rules** ([D7–D9](../project/decision-log.md)):

- _Professor_ assignments are many-to-many via `course_professors` scoped to an _offering_ (`offering_id`) with `is_primary`, `effective_from`, `effective_to` (nullable = ongoing), `semester`, `assigned_by`, `assigned_at`
- **Mid-term replacement**: End the old assignment by setting `effective_to` to the day before the change; create a new assignment with `effective_from` = change date. History is never rewritten — old sessions stay attributed to the original professor
- Any professor with an **active assignment** for the _offering_ + _semester_ may open _sessions_
- Assistants are secondary assignments (`is_primary=false`)

#### Enrolled Students Tab

Shows roster with _section_ filter ([D2](../project/decision-log.md)), bulk CSV enroll action.

#### Settings Tab

Edits _offering_ defaults: _present window_, _late window_, _geofence radius_.

---

## 3. Student & Professor Import

### 3.1 Student CSV Import — `/admin/students/import`

[FIG: Three-step import: Download Template → Upload File → Preview (shows new/duplicates/errors) → Confirm Import]

**CSV Template Columns**:

```
student_id, first_name, middle_name, last_name, email, program_code, section, year_level
```

- **Email** is the _registration lookup key_ — students claim their record by registering with this email + OTP ([Claim-Based Registration](../project/glossary.md#claim-based-registration))
- **Section** is stored on the _student_ only (not on _enrollments_) per [D2](../project/decision-log.md)
- **Program Code** in the CSV maps to the _program_ hierarchy (offering + year level) for initial enrollment

### 3.2 Professor CSV Import — `/admin/professors` → [Import CSV]

**CSV Template Columns**:

```
first_name, middle_name, last_name, email, department
```

- **Email** is the _registration lookup key_ for professors
- After import, assign courses via the Professor Management screen or Course Detail → Professors tab

---

## 4. Professor Assignment

### 4.1 Assigning a Professor to a Course

1. Navigate to **Course Detail** → **Professors Tab** (`/admin/courses/{cid}`)
2. Click **[+Assign Professor]**
3. Select professor, choose _Primary_ or _Assistant_, set:
   - `effective_from` (start date)
   - `effective_to` (optional — leave blank for ongoing)
   - `semester` (must match a term code from the _year level's term structure_)
4. Save → assignment appears with history log

### 4.2 Mid-Term Replacement (Professor Handover)

**Scenario**: Professor Smith is replaced by Professor Garcia mid-semester.

1. Open the existing assignment for Professor Smith
2. Set `effective_to` = day before the handover date
3. Create a new assignment for Professor Garcia with `effective_from` = handover date
4. Both professors can open _sessions_ during the overlap; the system attributes each _session_ to the professor who opened it

> **Key Principle** ([D8](../project/decision-log.md)): History is never rewritten. Sessions opened by Professor Smith remain under Professor Smith's name.

### 4.3 Professor Management — `/admin/professors`

[FIG: Professor Management table with Name, Department, Email, Courses Assigned, Status, Claim status; [+Add], [Import CSV], [Deactivate], [Reset Pwd], [Archive]]

- **Claim status**: `Unclaimed` (professor hasn't registered) / `Claimed` (professor has completed [Claim-Based Registration](../project/glossary.md#claim-based-registration))
- Use **[Reset Pwd]** if a professor loses access

---

## 5. Analytics & Reports

### 5.1 Accessing Analytics — `/admin/analytics`

[FIG: Analytics & Reports with filter rail (Scope: Program ▸ Year ▸ Term ▸ Session Type; Time range: presets + From/To date; Advanced: Courses ▸ Risk level), seven tabs: Overview, Course Comparison, Trends, At-Risk, Staging, Attendance, Export]

> The **Attendance** tab mirrors the same filter rail layout (Scope/Time range/Advanced) and adds its own Course ▸ Professor ▸ Status ▸ Student search fields inside the Advanced panel.

### 5.2 Filter Rail (Cascading Filters)

| Filter           | Description                                                              |
| ---------------- | ------------------------------------------------------------------------ |
| **Program**      | Select a _program_ (e.g., BSCS)                                          |
| **Year**         | Select _year level_ within that program                                   |
| **Term**         | Select _term_ from the year level's _term structure_                     |
| **Session Type** | Lecture (LEC) / Laboratory (LAB) / All                                   |
| **Granularity**  | Daily / Weekly / Monthly — shown **only on the Trends tab**               |
| **Courses**      | Multi-select _courses_ with search (scoped to program/year/term)          |
| **Risk level**   | High / Medium / Low / All (Advanced panel)                               |
| **Date presets** | Today / This week / This month / This year / All time                    |
| **Date Range**   | From / To date picker (defaults to **All time**)                         |

Filters **auto-apply** on change — there is no manual Apply button. Use **Reset filters** to clear. The **Advanced filters** toggle shows an active-count badge and contains the Courses picker, Risk level, and a **Clear advanced** button. At-Risk and Staging tabs also support a **student name search** (`q`). Comparison, Trends, At-Risk, and Staging tabs paginate (First/Prev/numbered/Next/Last); the Attendance tab paginates its records the same way. Comparison and At-Risk rows link to the admin course/student pages.

### 5.3 Understanding the Two Rate Metrics

| Metric                 | Formula                              | When to Use                                                      |
| ---------------------- | ------------------------------------ | ---------------------------------------------------------------- |
| **Compliance Rate**    | `present / total`                    | **Default display**. Strict measure — only on-time scans count   |
| **Participation Rate** | `(present + late + excused) / total` | Broader measure — includes _late_ and _excused_ as participation |

> **Key Difference** ([D36](../project/decision-log.md)): _Excused_ counts as present for Participation Rate but not for Compliance Rate. Toggle via the metric selector in Trends tab.

### 5.4 Tab Reference

#### Overview Tab

KPI cards: Total Students, Active Sessions, Avg Compliance Rate, Avg Participation Rate.

#### Course Comparison Tab

[FIG: Grouped bars showing same course across cohorts (e.g., BSCS·Y1 CS101 88%, BSIT·Y1 CS101 91%)]

- Implements [D34](../project/decision-log.md): same _course_ shown once per _cohort_ it spans
- Bars represent Compliance Rate (default) or Participation Rate (toggle)

#### Trends Tab

[FIG: Multi-series line chart with granularity toggle (Daily/Weekly/Monthly), metric toggle (Compliance/Participation)]

- Visualizes attendance trends over the selected date range
- Supports comparison across multiple _courses_

#### At-Risk Tab

[FIG: Table with Student, Course, Absence %, Streak, Trend Arrow, Risk Level badge; [Refresh Risk Scores] button]

**Risk Levels** ([D35](../project/decision-log.md)):

| Level      | Criteria (any one triggers)                                            |
| ---------- | ---------------------------------------------------------------------- |
| **High**   | Absence rate > 30% OR streak ≥ 3 consecutive misses                    |
| **Medium** | Absence rate > 15% OR sync-lag pending ≥ 5 OR trend slope < −0.05/week |
| **Low**    | Below all thresholds                                                   |

- Computed nightly via batch job (02:00 default, configurable via `RISK_BATCH_CRON`)
- **[Refresh Risk Scores]** triggers manual recomputation (admin-only)

#### Staging Tab

Dry-run review of staged risk scores: promote or discard batches before they affect the At-Risk tab.

#### Attendance Tab

Per-course attendance snapshot (wireframe 4.6), relocated here from the old `/admin/attendance` page ([ADR-083](../project/decision-log.md)).

- **Filters**: Course ▸ Professor ▸ Date From / Date To (each change re-runs the snapshot)
- **Sortable columns**: Course, Sessions, Avg (compliance), Trend
- **Trend** compares second-half against first-half compliance of the filtered sessions (`↑` rising · `→` flat · `↓` falling)
- Course codes deep-link to the course detail page
- **[Print]** prints the on-screen table · **[Export Overview]** downloads CSV for the current filters (server-first, falling back to the on-screen rows)

> Deep link: `/admin/analytics?tab=attendance` — the dashboard's "Attendance at a glance" strip links here.

#### Export Tab

Downloads CSV/PDF of the current filter set (attendance, students, risk scores).

---

## 6. Academic Structure Updates

### 6.1 What Replaced "Year + Section Promotion"

The legacy "Year + Section Promotion" (grade-dependent) was removed per [D38](../project/decision-log.md). It is replaced by **Academic Structure Updates** — manual, intentional, audited changes through the Program Management screens.

### 6.2 Making Structural Changes

Access via **System Settings** → **Academic Structure Updates** → **[Edit Programs ➜]** (deep-links to `/admin/programs`)

**Supported Operations**:

| Operation                                       | Screen                          | Audited |
| ----------------------------------------------- | ------------------------------- | ------- |
| Add/rename _program_                            | Programs List (4.5a)            | Yes     |
| Add/rename _year level_                         | Program Detail (4.5b)           | Yes     |
| Edit _term structure_ (add/remove/rename terms) | Program Detail → [Manage Terms] | Yes     |
| Create new _offering_ for a program/year/semester | Year-Level Courses (4.5c)       | Yes     |
| Edit _offering_ defaults (schedule, windows, GPS) | Offering Detail → Settings      | Yes     |

**Last Structural Change** is displayed on the System Settings screen with timestamp and admin name.

> **Warning**: These changes affect enrollment validation, _session_ scheduling, and analytics. Perform during breaks, not mid-semester.

---

## 7. Backup & Restore

### 7.1 Full Database Backup

[FIG: System Settings Backup block showing Status, Last Run, [Backup Now], [Download], retention note (30D+12M), encryption badge; Analytics Export section]

**Backup Scope** ([D39](../project/decision-log.md)):

- **Full dump**: `pg_dump -Fc` of **EVERY table** — nothing excluded by default
- **Encryption**: AES-256-GCM in-process, with a per-file PBKDF2 salt and independently authenticated chunks (key from `BACKUP_ENCRYPTION_KEY`, key version tracked)
- **Compression**: gzip
- **Storage**: Local (`BACKUP_LOCAL_DIR`) or S3-compatible (`BACKUP_S3_BUCKET`, `BACKUP_S3_ENDPOINT`) via `BACKUP_STORAGE_TYPE`
- **Retention**: Last 30 daily + 12 monthly completed backups (pruned automatically; failed runs remain in `backup_log`)
- **Logging**: Every backup run — completed or failed — is recorded in `backup_log`; failures store the error (`error`), and both completed and failed runs write an `audit_logs` row (`create` on `backup`)

**To Run a Backup**:

1. Go to **System Settings** (`/admin/system/settings`)
2. Click **[💾 Backup Now]** in the Full Database Backup section
3. Wait for completion — on success the Backup panel updates to "Healthy" with a timestamp; on failure the page shows the error banner, and reloading shows the failed run in the list
4. Click **[📥 Download]** to retrieve the encrypted `.sql.gz.enc` file

> **Failed runs**: a manual or scheduled failure remains in `backup_log` (and in the Backup panel as **Failed** when refreshed) and cannot be downloaded — only completed backups can be downloaded. Its failed row and audit row survive the failed request/cron transaction: manual failures are attributed to the requesting admin, while scheduled runs are unattributed (`performed_by` null). A scheduled run that skips because `BACKUP_ENCRYPTION_KEY` is unset (or because a backup is already running) writes no row and logs `CRITICAL`/`WARNING`; a pre-run configuration rejection such as an unsupported `BACKUP_STORAGE_TYPE` also writes no row ([ADR-100](../project/decision-log.md)).

### 7.2 Analytics Export

Separate from backups — exports aggregated reporting data (CSV/PDF) without touching the backup pipeline.

### 7.3 Restore Procedure

**Preconditions**:

- Staging environment available
- Backup file downloaded (`backup_<TIMESTAMP>.sql.gz.enc`)
- `BACKUP_ENCRYPTION_KEY` (matching `encryption_key_version` in `backup_log`)

**Steps**:

1. Decrypt (authenticates the container; a wrong key exits non-zero):

   ```bash
   PYTHONPATH=backend/src backend/.venv/bin/python -m features.system.backup_cli decrypt \
       --in backup_<TIMESTAMP>.sql.gz.enc \
       --out /tmp/backup_<TIMESTAMP>.sql.gz
   ```

2. Decompress: `gunzip /tmp/backup_<TIMESTAMP>.sql.gz`
3. Restore: `pg_restore --verbose --clean --no-acl --no-owner -d <target_db> /tmp/backup_<TIMESTAMP>.sql`
4. Verify: Run integrity checks (row counts, foreign keys, `backup_log` entry)
5. Promote to production after verification

> **Runbook**: See [Operations Runbooks](../operations/runbooks.md#restore-from-backup) for detailed steps.

---

## 8. Other Admin Screens

| Screen                   | Route                                 | Purpose                                               |
| ------------------------ | ------------------------------------- | ----------------------------------------------------- |
| **Student Management**   | `/admin/students`                     | CRUD, search, deactivate, reset password, archive     |
| **Professor Management** | `/admin/professors`                   | CRUD, course assignment, claim status                 |
| **Attendance Snapshot**  | `/admin/analytics?tab=attendance`     | Cross-course attendance summary (Analytics → Attendance tab) |
| **Audit Logs**           | `/admin/audit-logs`                   | System-wide action log with filters                   |
| **Archive**              | `/admin/students/archive`             | View/restore/permanently delete archived students     |
| **Liveness Review**      | `/admin/attendance`                   | Manual review of flagged/borderline scans (face review band 0.65-0.70, or geofence uncertainty). Rows are provisional `present`/`late` scans; if no action is taken the provisional status stands and counts in reports. Approve confirms, Reject overrides to `rejected` (audit row + optional note). `liveness_evidence.review_reason` records why the row was flagged. |
| **Admin Users**          | `/admin/users`                        | Manage user accounts (Admin and Super Admin; role-restricted) |
| **Face Enrollment**      | `/admin/students` → **Enroll face**   | Upload 3 photos or capture them via live camera; remove an existing enrollment (modal; real 512-d embedding) |

---

## Quick Reference: Key Routes

| Task                | Route                                       |
| ------------------- | ------------------------------------------- |
| Dashboard           | `/admin/dashboard`                          |
| Programs List       | `/admin/programs`                           |
| Program Detail      | `/admin/programs/{id}`                      |
| Year-Level Courses  | `/admin/programs/{pid}/years/{yid}/courses` |
| Course Detail       | `/admin/courses/{cid}`                      |
| Student Import      | `/admin/students/import`                    |
| Analytics & Reports | `/admin/analytics`                          |
| Attendance Review   | `/admin/attendance`                         |
| System Settings     | `/admin/system/settings`                    |
| Audit Logs          | `/admin/audit-logs`                         |
| Face Enrollment     | `/admin/students` → **Enroll face** (modal) |

---

_For technical details on data models, API contracts, or offline-first behavior, see the [Architecture Docs](../architecture/)._


---

## 9. Account Lockout Management

Admins (admin and super_admin) manage lockouts from `/admin/users` → **Lockout** button on a user row. Admins may only read lockout status for other admin accounts; mutations require a manageable target (professor/student).

1. Open the user's **Lockout** modal to view status (level, duration, locked-at/until, remaining, override).
2. Choose an action from the picker:
   - **Release lockout** — clears the active lockout immediately.
   - **Reset escalation counter** — forgives accumulated failures (does not unlock an active lock).
   - **Grant temporary override** — allows login during an active lockout for 1–60 minutes.
   - **Release and reset counter** — releases and resets escalation in one step.
   - **Revoke override** — ends an active override (separate section, only when an override is active).
3. Enter a reason (3–500 characters) — required for every action.
4. Submit. Actions are audited with the reason.

Notes:
- The picker hides actions that do not apply (e.g., release/override when the lockout has expired or the account is not locked).
- Permanently locked accounts show only **Release lockout**.
- A user's own row has no Lockout button; self-recovery uses the forgot-password flow.
- Successful password login resets the escalation level.
- Admins created or reset with a temporary password set a security question
  during the forced password change if no complete pair is stored yet; students, professors,
  and Super Admins use the password-only flow. Setting the permanent password
  rotates the session in place, so the admin stays signed in and lands in the
  portal instead of being returned to the login page.
- Super Admins manage their break-glass recovery code from **Profile → Recovery Code**
  (password-verified). The code is single-use: after a successful password
  recovery it is consumed and must be rotated via the same form. Forgot-password
  step 1 reports `recovery_code_mode: true` for Super Admin accounts that have a
  code set.

## Admin form conventions (student/professor/program/offerings)

- Add and Edit modals follow the `/admin/courses` pattern: required fields are marked with `*`, each field shows either an inline error or a helper hint, and validation prevents invalid submissions.
- Optional fields (Middle name, Section, Department, Description) can be left empty; on edit, clearing an optional field sends `null` and clears the stored value.
- Required fields on edit (First name, Last name, Email, Program, Year level, Program name) cannot be cleared; an empty value shows a field error and blocks save instead of silently keeping the old value.
- Student edit pre-populates the current Program and Year level from the roster response; change both together or leave them as-is.
- Reactivate actions use a confirmation modal and a success (green) color scheme; deactivate/delete remain danger (red).
- Offering settings (present/late windows, radius, classroom, coordinates) validate ranges inline and fall back to system defaults when blank.
