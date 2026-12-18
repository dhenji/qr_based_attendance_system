# Student Manual

> QR-Based Attendance System — Student Guide
>
> Covers: the scan flow, offline behavior, requesting excuses, calendar/schedule, settings limits.
>
> **Glossary**: All italicized terms are defined in the [Glossary](../project/glossary.md).
>
> **Routes** match the [Wireframes](../design/wireframes.md) screen map.

---

## Table of Contents

1. [Getting Started](#1-getting-started)
2. [Dashboard](#2-dashboard)
3. [The Scan Flow](#3-the-scan-flow)
4. [Offline Behavior](#4-offline-behavior)
5. [Attendance History](#5-attendance-history)
6. [Requesting Excuses](#6-requesting-excuses)
7. [Schedule / Calendar](#7-schedule--calendar)
8. [Notifications](#8-notifications)
9. [Profile & Settings](#9-profile--settings)

---

## 1. Getting Started

### 1.1 First-Time Registration (Claim-Based)

1. Open the app and click **Register**
2. Select **Student** role
3. Enter your **official university email** (must match an admin-seeded roster record)
4. You will receive a 6-digit **OTP** — enter it within 5 minutes
5. Set your password (policy: 8+ chars, 1 upper, 1 lower, 1 number, 1 symbol)
6. Your name, _program_, _section_, and _year level_ are pulled from the roster automatically — nothing is typed

> **Important**: Your _student number_ ([D19](../project/decision-log.md)) identifies your roster record, but attendance never scans a student-ID QR. Your identity comes from your signed-in account, and the scan's student-number field is only a confirmation check. Course context always comes from the verified _session_.

### 1.2 Permissions

Before scanning, you will be prompted to allow:

- **Camera**: Required for the session QR step and the face-liveness challenge
- **GPS**: Required for _geofence_ validation

---

## 2. Dashboard

### 2.1 Student Dashboard — `/student/dashboard`

[FIG: Dashboard showing greeting, Attendance Rate hero, Scans today and Total scans KPI cards, Scan QR Attendance button, Today's Schedule with status badges]

**Summary Cards**:

| Card                | Meaning                                                                      |
| ------------------- | ---------------------------------------------------------------------------- |
| **Attendance Rate** | Your overall _compliance rate_ (`present / total_expected_sessions`)         |
| **Scans today**     | Your scans recorded today (UTC day, matching the backend's `scans_today`)    |
| **Total scans**     | Total scans across all _courses_                                             |

**Today's Schedule**: Shows each class meeting scheduled for today (filtered
by the institution's weekday) with its start/end time and status:

- Upcoming
- In progress
- Completed

The status is computed from the institution's clock, not your device's, and the
dashboard updates it while the page stays open — a class flips from Upcoming to
In progress to Completed within about 30 seconds of its scheduled boundaries,
without a reload. An empty day shows "No classes scheduled for today."

---

## 3. The Scan Flow

The scan is a guided, single-page flow at `/student/scan` (not five separate
URLs). It is **sequential** per [D27](../project/decision-log.md), as amended by
[ADR-083](../project/decision-log.md): you cannot skip stages. Student identity
always comes from your signed-in account; the student-number field is a
confirmation gate, not an identity source.

### Stage 1: Session Entry

[FIG: Session code input + Verify button, QR scanner, error states]

1. Look at the projector in your classroom — the _session code_ is displayed
   (e.g. `A7X-9K2M`), or scan the join QR shown beside it.
2. Type the code into **Session Code (manual entry)**, use the camera scanner,
   upload a QR image, or open the join link.
3. Click **Verify Code** (or let the scanned link verify it for you).

The server verifies the code and fetches the _session_ config (windows,
duration, _geofence_ radius, classroom). On failure, a generic "Invalid code"
message is shown (no detail leak about the wrong program or an expired
_session_).

> **Session QR:** the professor's live page displays a scannable QR whose text
> is a join URL (`/student/scan?code=…`). Scanning it (camera or upload),
> pasting it, or opening the link extracts the code and auto-verifies the
> session, including across the login redirect. A QR that encodes only the bare
> code still verifies.

> **Session details:** once the code verifies, the Session Confirmation screen lists the course, session type, scheduled start time, session expiry, class end, and location before you confirm attendance. The displayed start time reflects the professor's configured (and any overridden) class start.

### Stage 2: Confirm Student ID

[FIG: Student ID field prefilled from the profile + Check button]

1. Your _student number_ is prefilled from your signed-in profile.
2. Correct it if needed, then click **Check**.
3. The server resolves your student record from your **account**, not from the
   number you type, and compares the number case-insensitively. A mismatch is
   rejected with `student_number_mismatch`.
4. The same call checks enrollment and whether you already scanned this
   _session_.

**Possible failures**:

- `not_enrolled` — you are not registered for this _course_
- `duplicate_scan` — this _session_ is already recorded for you
- `student_number_mismatch` — the number does not match your account
- `face_not_enrolled` — you have no active face enrollment; contact an administrator
- `session_not_started` — the session has not reached its scheduled start time yet
- `session_expired` — the session's scan window has closed

### Stage 3: Location Check

[FIG: GPS accuracy pill, distance-to-boundary meter, pass/fail indicator, [Retry Location] and Continue]

Before the camera opens, the app requests a bounded high-accuracy GPS fix
(watchPosition, up to three fixes, stopping early once accuracy is ≤ 50 m) and
shows your accuracy, distance to the classroom, and the required radius. It
pre-checks the distance with the **Haversine formula** against the _session_ (or
_course_ default) _geofence_ center + radius ([D17](../project/decision-log.md)).
The server repeats the geofence check on submit.

- **Within the radius** — **Continue** unlocks; **Retry Location** disappears.
- **Outside the radius** — move closer and retry; Continue stays disabled.
- **Low accuracy but inside the uncertainty band** — you may continue; the scan
  is accepted and flagged for admin review instead of being rejected.

> **Privacy Note**: GPS is used only for attendance validation during active scans. Your location is not tracked outside of scan sessions.

### Stage 4: Face Liveness

[FIG: Live camera with face detected indicator, six-step liveness stepper (Blink → Turn left → Center → Turn right → Center → Done) with progress dots, offline badge variant]

> The live camera preview is mirrored selfie-style, so "Turn left"/"Turn right"
> instructions point in the direction you move on screen. The underlying
> detection uses the original (unmirrored) frames.

**Liveness Challenge** ([D31](../project/decision-log.md)):

```
● ○ ○ ○ ○ ○  Blink          (Step 1 of 6)
○ ● ○ ○ ○ ○  Turn left      (Step 2 of 6)
○ ○ ● ○ ○ ○  Center         (Step 3 of 6)
○ ○ ○ ● ○ ○  Turn right     (Step 4 of 6)
○ ○ ○ ○ ● ○  Center         (Step 5 of 6)
○ ○ ○ ○ ○ ●  Done           (Step 6 of 6)
```

1. Camera activates — detects your face
2. Follow the prompts: **Blink** → **Turn left** → **Center** → **Turn right** → **Center**
3. Progress dots advance on success; an "Automatically capture" style hint
   shows when you are aligned
4. The app sends the evidence bundle to the server, which re-checks the
   submitted signals (the three booleans, the EAR mean, and non-empty PnP
   evidence)

> **Face matching is implemented server-side.** The server compares your live
> face to your enrolled embedding and applies the pass/review/fail bands. The
> liveness challenge still runs. See
> [face-enrollment.md](../architecture/face-enrollment.md) §4.

### Stage 5: Result

[FIG: Success overlay (PRESENT/LATE + time), failure overlay with reason + [Try Again], offline queued "Evidence saved" variant]

Once location and liveness are captured, the app submits the scan. The server
repeats the geofence and liveness checks, matches your face, and decides the
status.

**Three possible outcomes**:

#### ✅ Success

- Status displayed: **PRESENT** or **LATE** (determined by _window timing_ per [D13](../project/decision-log.md))
- Time recorded
- Course name + cohort badge shown

#### ❌ Failure

- Reason displayed:
  - `duplicate_scan` — already scanned for this _session_
  - `outside_geofence` — GPS distance > radius
  - `liveness_failed` — failed the blink/turn challenge
  - `face_mismatch` — the server-computed similarity against your enrolled
    face fell below the match threshold (0.70); retry with better lighting or
    ask an administrator to re-enroll you
  - `not_enrolled` — not registered for this _course_
  - `session_expired` — scanned after `expires_at`
  - `student_number_mismatch` — the number does not match your account
  - `stub_embedding` — your face enrollment needs to be updated; contact an administrator to re-enroll
  - `face_embedding_unavailable` — face verification is temporarily unavailable; your enrollment is safe, so try again later or contact an administrator (do not re-enroll)
- A scan whose `status` is `rejected` shows "This attendance was submitted outside the permitted time window. Check the attendance schedule with your professor."
- **[Try Again]** — restart the scan flow where applicable (the failure overlay may instead offer **Go to Dashboard**, **View History**, or **Back** for duplicate/attempt-limit precheck failures)
- **[Request Excuse]** is available on **Attendance History** rows with status `absent`, `late`, or `rejected` ([Section 5.4](#54-row-actions))

#### ⏳ Offline Queued

- The overlay is titled **"Evidence saved"** and says "You are offline. The scan will verify automatically after sync."; select **Done** to return to the scan entry step
- Pending work appears as **`N pending`** on the scan-page offline banner and in the **Pending sync (N)** card on **Attendance History** (device-only scans are not attendance records yet)
- Records sync when you regain connectivity; the server re-validates the record on sync, so it can still be rejected (for example `session_expired`)
- A queued scan rejected on this device stays in the device queue with its mapped reason and **Retry** / **Discard** actions; if decryption fails (`queue_decryption_failed` / `queue_crypto_unavailable`) the stored ciphertext is preserved rather than overwritten
- If a new scan cannot be saved securely (`queue_encryption_failed` / `queue_crypto_unavailable`), the app shows that reason and does not fall back to storing the payload as plaintext; use an HTTPS connection with available device storage and try again
- Queued scan payloads are encrypted at rest in IndexedDB (`attendance_queue`) using AES-256-GCM and the device key; only retry/display metadata stays readable on the device

---

## 4. Offline Behavior

### 4.1 How Offline Scanning Works

Offline support covers a scan that is already in progress when connectivity
drops. It does **not** perform face-embedding matching on the device.

1. If the session was verified earlier on this device, the app can use its
   cached config when you enter the same code offline
2. The student-ID precheck is a server call, so it is skipped offline. Your
   identity is still resolved from the signed-in token when the scan syncs
3. Complete the location check and the liveness challenge; if the final upload cannot
   reach the server, the evidence is queued locally in the IndexedDB
   `attendance_queue` store. The scan payload is encrypted at rest
   (`{ v: 1, iv, ciphertext }`, AES-256-GCM under the device key, fresh IV per
   write, bound to the row id/type), so a queued payload is not stored as
   plaintext; only retry/display metadata (status, attempts, timestamps,
   last error) stays readable locally
4. On reconnection, background sync replays the queue. The server re-checks the
   session window, geofence, liveness evidence, enrollment, and duplicate

### 4.2 Offline Sync Status Banner

[FIG: Scan-page offline banner with `N pending` count and Retry now button, queued receipt, and Attendance History "Pending sync (N)" card]

| What you see                                           | Meaning                                                                                                                       |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| ⚠ You are offline · Records will sync when connected.  | Persistent scan-page banner while offline; shows `N pending` when queued scans exist                                          |
| 🔄 Back online · Syncing queued records.               | Shown on the scan page once connectivity returns while queued scans exist; offers **Retry now** (or **Syncing…** while running) |
| **Pending sync (N)** card (`Attendance History`)       | Lists device-only queued scans as `Queued` or `Rejected`, with attempt count/next retry for pending rows; **Sync now** is disabled offline |
| Rejected queue row `<sessionCode> · <reason>`          | A scan rejected on this device (including `queue_decryption_failed` / `queue_crypto_unavailable`); offers **Retry** and **Discard** without overwriting the stored ciphertext |

> **Expired Offline Scans** ([D16](../project/decision-log.md)): If `scanned_at` (device time) > `expires_at`, the server rejects the scan with reason `session_expired`. The synced record then appears in Attendance History and can be excused there if appropriate.

### 4.3 What to Do If Offline

- If you can reach the liveness stage, continue — the record is queued safely
- Check the scan-page banner or the **Pending sync (N)** card on Attendance History for queue status, retry timing, and rejected device rows
- If a queued row is rejected, use **Retry** (for temporary failures) or **Discard** (to remove it from this device); if a synced Attendance History row is absent/late/rejected, use **[Request Excuse]** on that row
- If a queue decryption error appears, do not clear browser storage or re-enroll your face; the app keeps the stored ciphertext intact. Reload and **Retry**, and **Discard** only if you intend to remove that queued scan. If a queue encryption/unavailable error appears when queuing a new scan, use an HTTPS connection with available device storage and try again

---

## 5. Attendance History

### 5.1 History — `/student/history`

[FIG: Summary strip (Compliance %, Participation %, record count), search + Course/Status filters, Print / Export CSV actions, sortable table (Date, Course, Status, Time) with [Request Excuse] and [Retake Attendance], paginator, "My excuse requests" panel below]

### 5.2 Summary Strip

| Metric                 | Formula                              | Meaning                                 |
| ---------------------- | ------------------------------------ | --------------------------------------- |
| **Compliance Rate**    | `present / total`                    | Strict — only on-time scans             |
| **Participation Rate** | `(present + late + excused) / total` | Broader — includes _late_ and _excused_ |

### 5.3 Filters

| Filter         | Options                                                         |
| -------------- | --------------------------------------------------------------- |
| **Search**     | Free text over the loaded history rows                          |
| **Course**     | All Courses, or one of your enrolled offerings                  |
| **Status**     | All Statuses, or one of Present, Late, Absent, Excused, Pending, Rejected |
| **Sort**       | Column headers: Date, Course, Status, Time                      |
| **Pagination** | Shared pager at the bottom of the table                         |

There is no Program/Year/Term/date-range control on this page — those scopes
are fixed by your account and the server's page size.

### 5.4 Row Actions

- **[Request Excuse]**: Available on rows with status Absent, Late, or Rejected — opens the excuse request form ([Section 6](#6-requesting-excuses))

---

## 6. Requesting Excuses

### 6.1 When to Request an Excuse

You may request an excuse if:

- You were **Absent** and had a valid reason (illness, emergency, etc.)
- You were **Late** and want to explain why
- You were **Rejected** due to a technical issue you couldn't control

### 6.2 How to Submit a Request

[FIG: Excuse Request form with Reason text field, optional Evidence file upload, [Submit Request] button, and original status display]

1. Go to **Attendance History** (`/student/history`)
2. Find the row with status Absent, Late, or Rejected
3. Click **[Request Excuse]**
4. Fill in:
   - **Reason**: Free-text explanation
   - **Evidence** (optional): Upload a file (e.g., doctor's note, photo, receipt)
5. Submit → status changes to `pending`

### 6.3 What Happens Next

| Step                  | What You See                                                                |
| --------------------- | --------------------------------------------------------------------------- |
| Submitted             | Status shows "⏳ Pending"                                                   |
| Approved by professor | Status changes to `📝 Excused` (counts as present for _Participation Rate_) |
| Rejected by professor | Status stays as original (Absent/Late/Rejected); reason shown               |

### 6.4 Checking Request Status

- Stay on **Attendance History** (`/student/history`) and scroll to **My excuse requests**
- Each request shows its status (`pending` / `approved` / `rejected`), the session, and the reviewer's note when one was left
- The history row's status updates when a professor decides

> **Important**: Excuse requests require professor review ([D21](../project/decision-log.md) path c). They are not automatic. Only professors may approve/reject.

---

## 7. Schedule / Calendar

### 7.1 Schedule — `/student/schedule`

[FIG: Weekly timetable with a highlighted "Today" column, color-coded course blocks, and a "Next class" card above the grid]

### 7.2 Viewing Your Schedule

The page is a single read-only **weekly timetable** (Sunday through Saturday):

- Each column is a day; each block is one of your enrolled _courses_, showing the
  course code, start/end time, and room
- The current institution day is highlighted
- A **Next class** card above the grid names the next course and its meeting days;
  when it starts later today, the card also counts down to it
- The header shows the institution's current date and your enrolled-course count

### 7.3 What the Page Does Not Do

There is no month view, week toggle, or tap-a-day detail sheet. The page renders
the weekly timetable directly; attendance history lives on the
[History](#5-attendance-history) page.

### 7.4 Important Notes

- **Static/read-only** — your schedule syncs from admin setup; you cannot modify it
- Schedule reflects your enrolled _courses_ from the admin roster
- If a _course_ is missing, contact your admin to check enrollment
- The **Today** highlight, **Next class** card, and its countdown use the
  institution's weekday and clock, not your device's — a student in another
  timezone sees the same class day as the campus

---

## 8. Notifications

### 8.1 Notifications — topbar bell (no dedicated page)

[FIG: NotificationBell dropdown with types (Attendance Recorded, Pending Sync, New Class Added, Session Expired), [Mark all as read] button]

Notifications live in the **bell icon** in the student topbar
(`NotificationBell` in `student/+layout.svelte`), not on a standalone
`/student/notifications` page — that page was designed but never shipped.

**Notification Types**:

| Icon | Type                | Meaning                                 |
| ---- | ------------------- | --------------------------------------- |
| ✅   | Attendance Recorded | Scan was successfully synced            |
| ⏳   | Pending Sync (N)    | N records queued; syncs when online     |
| 📅   | New Class Added     | Admin added a _course_ to your schedule |
| ❌   | Session Expired     | A _session_ you didn't scan has expired |

---

## 9. Profile & Settings

### 9.1 Profile — `/student/profile` (Read-Only)

[FIG: Profile showing student ID, name, section, program, year level, email, face enrollment status, "Changes handled by Admin" note]

**All identity fields are read-only** per [D32](../project/decision-log.md). Contact your admin for:

- Name changes
- Program/section updates
- Student ID corrections

**Face Enrollment Status** ([D28](../project/decision-log.md)):

- ✅ Enrolled — 3 photos uploaded; a real 512-d embedding is stored server-side
- ❌ Not enrolled — contact admin for face enrollment

### 9.2 Settings — `/student/settings`

[FIG: Settings with Appearance (theme toggle), Notifications (push toggle), Security (Change Password, MFA, Security Question), app version footer]

| Section           | Options                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| **Appearance**    | Theme: Light / Dark                                                                                         |
| **Notifications** | Push (on/off)                                                                                               |
| **Security**      | Change Password (opens the recovery page; logged-in users skip email entry and reuse is allowed), Set Up MFA, Set Security Question |
| **App Version**   | Display only (currently 1.10.0)                                                                             |

> GPS and camera access are requested by the scan flow itself, through the
> browser's permission prompt — there are no saved privacy toggles.

> **No Delete Account** option — removed per plan. If you need account removal, contact your admin.

---

## Quick Reference: Key Routes

| Task                           | Route                         |
| ------------------------------ | ----------------------------- |
| Dashboard                      | `/student/dashboard`          |
| Scan (session entry → result)  | `/student/scan`               |
| Attendance History             | `/student/history`            |
| Schedule / Calendar            | `/student/schedule`           |
| Notifications                  | Topbar bell (`NotificationBell`) — no standalone page |
| Profile                        | `/student/profile`            |
| Settings                       | `/student/settings`           |

---

## Troubleshooting

| Issue                        | Possible Cause                                       | Solution                                                            |
| ---------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------- |
| "Invalid code" in Stage 1        | Wrong code typed; _session_ expired; wrong _program_ | Check code on projector; ask professor to generate new _session_    |
| "Not enrolled" in Stage 2        | Email in wrong _course_ roster                       | Contact admin to verify enrollment                                  |
| "Student number mismatch"        | Typed number differs from your account               | Clear the field; use the prefilled number from your profile         |
| QR scanner has no QR to scan     | Professor UI now shows a scannable QR code beside the session code | Scan it, or open the join link / enter the code manually |
| "Outside geofence" after Stage 3 | Too far from classroom                               | Move closer; check classroom location with professor                |
| "Liveness failed" in Stage 4     | Camera angle; lighting; did not complete challenge   | Ensure face is centered; complete all 6 steps; retry                |
| "Face mismatch" in Stage 4       | Server-side match score below 0.70                   | Better lighting / face the camera; ask admin to re-enroll if it persists |
| "Session expired" after submit   | Scanned after `expires_at`                           | Cannot be undone; submit excuse request if valid reason             |
| Offline scan rejected            | `scanned_at` > `expires_at`                          | Submit excuse request; check device time is correct                 |
| Queue decryption/encryption error | Tampered/unreadable queued payload, or secure device storage/WebCrypto unavailable (`queue_decryption_failed` / `queue_encryption_failed` / `queue_crypto_unavailable`) | Reload and **Retry**; use HTTPS with available storage; do not clear site data. **Discard** only the affected queued row if it cannot sync; stored ciphertext is preserved on failure |

---

_For technical details on the scan pipeline, face embedding distribution, or offline-first sync, see the [Architecture Docs](../architecture/)._

