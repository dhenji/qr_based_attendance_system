import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from '$lib/api/client';
import { listSessions } from '$lib/features/session/service';
import { initProfessorCourses, professorState } from '$lib/features/professor/store.svelte';
import type { ProfessorCourseSummary } from '$lib/shared/types';
import type { SessionSummary } from '$lib/shared/types';
import type { ProfessorAttendanceItemResponse } from '$lib/shared/types';
import { invalidateAttendanceDirectory, listRecords } from './service';

vi.mock('$lib/api/client', () => ({
	get: vi.fn()
}));

vi.mock('$lib/features/session/service', () => ({
	listSessions: vi.fn()
}));

vi.mock('$lib/features/professor/store.svelte', () => ({
	initProfessorCourses: vi.fn(),
	professorState: {
		professor: null,
		loading: false,
		error: null,
		courses: [],
		coursesLoading: false,
		coursesError: null
	}
}));

const mockedGet = vi.mocked(get);
const mockedListSessions = vi.mocked(listSessions);
const mockedInitCourses = vi.mocked(initProfessorCourses);

const makeCourse = (overrides: Partial<ProfessorCourseSummary> = {}): ProfessorCourseSummary => ({
	offeringId: 10,
	courseId: 5,
	courseCode: 'CS101',
	courseName: 'Intro to CS',
	units: 3,
	programCode: 'BSCS',
	yearLevelLabel: '1st Year',
	semester: '1st',
	academicYear: '2025-2026',
	sections: ['A'],
	isPrimary: true,
	enrolledCount: 40,
	scheduleOk: true,
	scheduleDays: 'MWF',
	scheduleStartTime: '08:00',
	scheduleEndTime: '09:00',
	classroomName: 'Room 1',
	classroomLat: 1,
	classroomLng: 2,
	defaultPresentWindowMinutes: 15,
	defaultLateWindowMinutes: 15,
	defaultClassroomRadiusMeters: 50,
	sessionTypes: ['lecture'],
	components: [],
	nextSessionDate: null,
	nextSessionStart: null,
	nextSessionEnd: null,
	...overrides
});

const makeSession = (overrides: Partial<SessionSummary> = {}): SessionSummary => ({
	id: 100,
	offeringId: 10,
	sessionType: 'lecture',
	courseCode: 'CS101',
	courseName: 'Intro to CS',
	section: 'A',
	sessionCode: 'S-100',
	createdAt: '2026-01-01T08:00:00Z',
	expiresAt: '2026-01-01T09:00:00Z',
	scheduledEndTime: '2026-01-01T09:00:00Z',
	durationMinutes: 60,
	presentCount: 0,
	lateCount: 0,
	absentCount: 0,
	pendingCount: 0,
	status: 'closed',
	...overrides
});

const makeItem = (
	overrides: Partial<ProfessorAttendanceItemResponse> = {}
): ProfessorAttendanceItemResponse => ({
	id: 1,
	student_number: '2024-0001',
	student_name: 'Jane Doe',
	section: 'A',
	session_id: 100,
	session_type: 'lecture',
	status: 'present',
	original_status: null,
	scanned_at: '2026-01-01T08:05:00Z',
	scanned_via: 'qr_camera',
	face_match_score: 0.9,
	...overrides
});

beforeEach(() => {
	vi.clearAllMocks();
	invalidateAttendanceDirectory();
	professorState.courses = [makeCourse()];
	professorState.coursesError = null;
	mockedInitCourses.mockResolvedValue(undefined);
	mockedListSessions.mockResolvedValue({ items: [], total: 0, page: 1, size: 100 });
	mockedGet.mockResolvedValue({ items: [], total: 0, page: 1, size: 20 });
});

describe('attendance listRecords', () => {
	it('joins the session directory and course identity, normalizing wire values', async () => {
		professorState.courses = [makeCourse({ sections: ['A', 'B'] })];
		mockedListSessions.mockResolvedValueOnce({
			items: [
				makeSession({ id: 100, sessionCode: 'S-100' }),
				makeSession({
					id: 101,
					sessionCode: 'S-101',
					createdAt: '2026-01-02T08:00:00Z',
					expiresAt: null
				})
			],
			total: 2,
			page: 1,
			size: 100
		});
		mockedGet.mockResolvedValue({
			items: [
				makeItem({ id: 1, session_id: 100, scanned_via: 'qr_camera', face_match_score: 0.9123 }),
				makeItem({ id: 2, session_id: 101, scanned_via: 'manual_code', face_match_score: null, section: null }),
				makeItem({ id: 3, session_id: 999, scanned_via: 'nfc', face_match_score: 1.5 })
			],
			total: 3,
			page: 1,
			size: 20,
			counts: { present: 2, late: 1, absent: 0, excused: 0, pending: 0, rejected: 0 }
		});

		const result = await listRecords();

		expect(mockedListSessions).toHaveBeenCalledWith({
			from: undefined,
			to: undefined,
			offeringId: undefined,
			sessionType: undefined,
			page: 1,
			size: 100
		});
		expect(mockedGet).toHaveBeenCalledWith('attendanceList', {
			sort_by: 'date',
			sort_dir: 'desc',
			page: '1',
			size: '20'
		});

		const [known, second, missing] = result.items;
		expect(known.session_code).toBe('S-100');
		expect(known.course_code).toBe('CS101');
		expect(known.course_name).toBe('Intro to CS');
		expect(known.section).toBe('A');
		expect(known.offering_id).toBe(10);
		expect(known.scanned_via).toBe('qr');
		expect(known.face_match_score).toBeCloseTo(91.23);
		expect(known.sessionKnown).toBe(true);

		expect(second.session_code).toBe('S-101');
		expect(second.created_at).toBe('2026-01-02T08:00:00Z');
		expect(second.expires_at).toBe('2026-01-02T08:00:00Z');
		expect(second.scanned_via).toBe('manual');
		expect(second.face_match_score).toBeUndefined();
		expect(second.section).toBe('A, B');

		expect(missing.session_code).toBe('—');
		expect(missing.offering_id).toBe(0);
		expect(missing.course_code).toBe('—');
		expect(missing.course_name).toBe('');
		expect(missing.created_at).toBe(missing.scanned_at);
		expect(missing.expires_at).toBe(missing.scanned_at);
		expect(missing.scanned_via).toBe('nfc');
		expect(missing.face_match_score).toBe(1.5);
		expect(missing.sessionKnown).toBe(false);

		expect(result.missingCount).toBe(1);
		expect(result.directoryIncomplete).toBe(true);
	});

	it('prefers server aggregates and leaves missing counters at zero', async () => {
		mockedGet.mockResolvedValue({
			items: [makeItem()],
			total: 10,
			page: 2,
			size: 5,
			counts: { present: 7, late: 2, excused: 1 },
			total_sessions: 4,
			total_students: 9
		});

		const result = await listRecords({ page: 2, size: 5 });

		expect(result.counts).toEqual({
			present: 7,
			late: 2,
			absent: 0,
			excused: 1,
			pending: 0,
			rejected: 0
		});
		expect(result.total_sessions).toBe(4);
		expect(result.total_students).toBe(9);
		expect(result.page).toBe(2);
		expect(result.size).toBe(5);
	});

	it('falls back to page counts and distinct sessions when the envelope has no aggregates', async () => {
		mockedListSessions.mockResolvedValue({
			items: [makeSession({ id: 1 }), makeSession({ id: 2 })],
			total: 2,
			page: 1,
			size: 100
		});
		mockedGet.mockResolvedValue({
			items: [
				makeItem({ id: 1, session_id: 1, status: 'present' }),
				makeItem({ id: 2, session_id: 1, status: 'late' }),
				makeItem({ id: 3, session_id: 2, status: 'rejected' }),
				makeItem({ id: 4, session_id: 999, status: 'excused' })
			],
			total: 4,
			page: 1,
			size: 20
		});

		const result = await listRecords();

		expect(result.counts).toEqual({
			present: 1,
			late: 1,
			absent: 0,
			excused: 1,
			pending: 0,
			rejected: 1
		});
		expect(result.total_sessions).toBe(3);
		expect(result.total_students).toBe(0);
		expect(result.missingCount).toBe(1);
	});

	it('maps every filter to the wire query and resolves a unique course code', async () => {
		mockedGet.mockResolvedValue({ items: [], total: 0, page: 3, size: 25 });

		await listRecords({
			offeringId: 10,
			programId: 2,
			yearLevelId: 3,
			academicYear: '2025-2026',
			semester: '1st',
			course: 'CS101',
			section: 'A',
			sessionId: 77,
			sessionType: 'lab',
			status: 'late',
			search: 'jane',
			from: '2026-01-01',
			to: '2026-01-31',
			sortBy: 'student',
			sortDir: 'asc',
			page: 3,
			size: 25
		});

		expect(mockedGet).toHaveBeenCalledWith('attendanceList', {
			sort_by: 'student',
			sort_dir: 'asc',
			page: '3',
			size: '25',
			offering_id: '10',
			course_id: '5',
			program_id: '2',
			year_level_id: '3',
			academic_year: '2025-2026',
			semester: '1st',
			section: 'A',
			session_id: '77',
			search: 'jane',
			session_type: 'lab',
			status: 'late',
			date_from: '2026-01-01',
			date_to: '2026-01-31'
		});
	});

	it('does not push down an ambiguous or unknown course code', async () => {
		professorState.courses = [
			makeCourse({ offeringId: 10, courseId: 5 }),
			makeCourse({ offeringId: 11, courseId: 6 })
		];
		mockedGet.mockResolvedValue({ items: [], total: 0, page: 1, size: 20 });

		await listRecords({ course: 'CS101' });

		expect(mockedGet).toHaveBeenCalledWith('attendanceList', {
			sort_by: 'date',
			sort_dir: 'desc',
			page: '1',
			size: '20'
		});
		expect(mockedListSessions).toHaveBeenCalledWith(
			expect.objectContaining({ offeringId: undefined })
		);

		await listRecords({ course: 'NOPE' });

		expect(mockedGet).toHaveBeenLastCalledWith('attendanceList', {
			sort_by: 'date',
			sort_dir: 'desc',
			page: '1',
			size: '20'
		});
	});

	it('warms the session directory once per scope and refetches after invalidation', async () => {
		mockedGet.mockResolvedValue({ items: [], total: 0, page: 1, size: 20 });

		await listRecords();
		await listRecords();
		expect(mockedListSessions).toHaveBeenCalledTimes(1);

		await listRecords({ from: '2026-02-01' });
		expect(mockedListSessions).toHaveBeenCalledTimes(2);

		invalidateAttendanceDirectory();
		await listRecords({ from: '2026-02-01' });
		expect(mockedListSessions).toHaveBeenCalledTimes(3);
	});

	it('pages the directory until a short page, then stops', async () => {
		mockedListSessions
			.mockResolvedValueOnce({
				items: Array.from({ length: 100 }, (_, index) => makeSession({ id: index + 1 })),
				total: 101,
				page: 1,
				size: 100
			})
			.mockResolvedValueOnce({
				items: [makeSession({ id: 101 })],
				total: 101,
				page: 2,
				size: 100
			});
		mockedGet.mockResolvedValue({ items: [], total: 0, page: 1, size: 20 });

		await listRecords();

		expect(mockedListSessions).toHaveBeenCalledTimes(2);
		expect(mockedListSessions).toHaveBeenLastCalledWith(
			expect.objectContaining({ page: 2, size: 100 })
		);
	});

	it('degrades to unknown sessions when the directory fails', async () => {
		mockedListSessions.mockRejectedValueOnce(new Error('offline'));
		mockedGet.mockResolvedValue({
			items: [makeItem({ session_id: 42, scanned_at: '2026-03-03T10:00:00Z' })],
			total: 1,
			page: 1,
			size: 20
		});

		const result = await listRecords();

		expect(result.items[0].sessionKnown).toBe(false);
		expect(result.items[0].session_code).toBe('—');
		expect(result.items[0].created_at).toBe('2026-03-03T10:00:00Z');
		expect(result.directoryIncomplete).toBe(true);
	});

	it('warms the professor course join only when it is empty and error-free', async () => {
		professorState.courses = [];
		await listRecords();
		expect(mockedInitCourses).toHaveBeenCalled();

		vi.clearAllMocks();
		invalidateAttendanceDirectory();
		professorState.courses = [];
		professorState.coursesError = 'nope';
		await listRecords();
		expect(mockedInitCourses).not.toHaveBeenCalled();

		vi.clearAllMocks();
		invalidateAttendanceDirectory();
		professorState.courses = [makeCourse()];
		professorState.coursesError = null;
		await listRecords();
		expect(mockedInitCourses).not.toHaveBeenCalled();
	});
});
