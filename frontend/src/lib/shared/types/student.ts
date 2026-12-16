// student.ts
// Student domain types.
//
// `Student` is the camelCase view-model used across the UI. `StudentProfile` and
// `StudentDashboard` are the raw snake_case wire shapes from
// docs/architecture/api-contracts.md ("Profile & Settings", "Dashboard
// Summaries") — services map them to view-models.
export interface Student {
  id: string;
  userId: string;
  studentNumber: string;
  email?: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  programCode: string;
  programName?: string;
  yearLevelLabel: string;
  section?: string;
  faceEnrolled: boolean;
  faceEnrolledAt?: string;
  faceEmbeddingVersion?: number;
  createdAt?: string;
  scanCount?: number;
  isActive: boolean;
}

// GET /student/profile
export interface StudentProfileResponse {
  student_number: string;
  first_name: string;
  middle_name: string | null;
  last_name: string;
  email: string;
  program_code: string;
  year_level_label: string;
  section: string | null;
  is_active: boolean;
  face_enrolled: boolean;
  face_enrolled_at: string | null;
  face_embedding_version: number;
  created_at: string;
  scan_count: number;
}

// GET /student/dashboard
export type TodayScheduleStatus = 'upcoming' | 'in_progress' | 'completed';

// One of today's classes. `status` is relative to the institution's wall clock
// at request time (the timetable is institution-local, not an instant).
export interface TodayScheduleEntryResponse {
  offering_id: number;
  course_code: string;
  course_name: string;
  schedule_days: string;
  schedule_start_time: string;
  schedule_end_time: string;
  classroom_name: string | null;
  professor_name: string | null;
  status: TodayScheduleStatus;
}

export interface StudentDashboardResponse {
  // Institution clock the `today_schedule` statuses were labelled against.
  // The page advances `current_time` with monotonic elapsed time, so an open
  // dashboard re-labels rows without trusting the device clock.
  timezone: string;
  current_time: string;
  compliance_rate: number;
  scans_today: number;
  total_scans: number;
  today_schedule: TodayScheduleEntryResponse[];
  recent_activity: unknown[];
}

// GET /student/schedule
// Wire shapes mirror backend/src/features/student/schema.py ScheduleItem /
// ScheduleResponse exactly (snake_case): one row per active enrollment,
// ordered by offering_id. Empty enrollments return { offerings: [] }.
export interface ScheduleItemResponse {
  offering_id: number;
  course_id: number;
  course_code: string;
  course_name: string;
  program_code: string;
  year_level_label: string;
  semester: string;
  schedule_days: string;
  schedule_start_time: string;
  schedule_end_time: string;
  classroom_name: string | null;
  professor_name: string | null;
}

export interface ScheduleResponse {
  // Institution clock the wall-clock schedule belongs to. The page uses these
  // to pick "today" and the next-class countdown; it never reads the device
  // weekday or hours for schedule logic.
  timezone: string;
  current_time: string;
  offerings: ScheduleItemResponse[];
}

// getSchedule() view-model: the rows plus the server clock that anchors them.
export interface StudentSchedule {
  timezone: string;
  currentTime: string;
  classes: ScheduledClass[];
}

// ScheduledClass is the camelCase view-model pages render.
export interface ScheduledClass {
  offeringId: number;
  courseId: number;
  courseCode: string;
  courseName: string;
  programCode: string;
  yearLevelLabel: string;
  semester: string;
  scheduleDays: string;
  scheduleStartTime: string;
  scheduleEndTime: string;
  classroomName?: string;
  professorName?: string;
}
