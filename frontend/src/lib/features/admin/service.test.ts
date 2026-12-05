import { describe, it, expect, vi, beforeEach } from 'vitest';
import { del, get, getText, patch, post, postForm, TEXT_EXPORTS } from '$lib/api/client';
import type {
	AdminOfferingResponse,
	AdminProfessorResponse,
	AdminStudentDetailResponse,
	AdminStudentResponse,
	AdminUserCreateResponse,
	AdminUserResponse,
	LockoutStatusResponse
} from '$lib/shared/types';
import {
	createStudent,
	createUser,
	deactivateUser,
	downloadProfessorTemplate,
	downloadStudentTemplate,
	getFaceEnrollmentStatus,
	getLockoutStatus,
	getProfessor,
	getStudent,
	grantLockoutOverride,
	hardDeleteProfessor,
	hardDeleteStudent,
	importProfessors,
	importStudents,
	listOfferings,
	listProfessors,
	listStudents,
	listUsers,
	reactivateUser,
	releaseLockout,
	resetLockoutCounter,
	resetProfessorPassword,
	resetStudentPassword,
	resetUserPassword,
	revokeFaceEnrollment,
	revokeLockoutOverride,
	setProfessorActive,
	setStudentActive,
	toAdminUser,
	updateProfessor,
	updateStudent,
	uploadFaceEnrollment
} from './service';

vi.mock('$lib/api/client', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/api/client')>();
	return {
		...actual,
		get: vi.fn(),
		post: vi.fn(),
		patch: vi.fn(),
		del: vi.fn(),
		postForm: vi.fn(),
		getText: vi.fn()
	};
});

const mockedGet = vi.mocked(get);
const mockedPost = vi.mocked(post);
const mockedPatch = vi.mocked(patch);
const mockedDel = vi.mocked(del);
const mockedPostForm = vi.mocked(postForm);
const mockedGetText = vi.mocked(getText);

const makeStudentResponse = (
	overrides: Partial<AdminStudentResponse> = {}
): AdminStudentResponse => ({
	id: 1,
	student_id: '2024-0001',
	first_name: 'Jane',
	middle_name: null,
	last_name: 'Doe',
	email: 'jane@example.edu',
	program_id: 2,
	year_level_id: 3,
	program_code: 'BSCS',
	year_level_label: '1st Year',
	section: null,
	is_active: true,
	claim_status: 'Claimed',
	face_enrolled: false,
	created_at: '2026-01-01T00:00:00Z',
	scan_count: 4,
	...overrides
});

const makeProfessorResponse = (
	overrides: Partial<AdminProfessorResponse> = {}
): AdminProfessorResponse => ({
	id: 7,
	first_name: 'Ada',
	middle_name: null,
	last_name: 'Lovelace',
	email: 'ada@example.edu',
	department: null,
	is_active: true,
	claim_status: 'Claimed',
	assigned_courses: [],
	created_at: '2026-01-01T00:00:00Z',
	...overrides
});

const makeUserResponse = (overrides: Partial<AdminUserResponse> = {}): AdminUserResponse => ({
	id: 9,
	email: null,
	role: 'admin',
	first_name: null,
	last_name: null,
	is_active: true,
	must_change_password: false,
	last_login: null,
	created_at: '2026-01-01T00:00:00Z',
	...overrides
});

const makeLockoutResponse = (
	overrides: Partial<LockoutStatusResponse> = {}
): LockoutStatusResponse => ({
	user_id: 9,
	email: null,
	role: 'admin',
	is_locked: true,
	is_permanently_locked: false,
	locked_at: null,
	lockout_level: 2,
	lockout_duration_minutes: 5,
	locked_until: null,
	remaining_minutes: null,
	last_lockout_at: null,
	override_until: null,
	override_remaining_minutes: null,
	...overrides
});

const makeOfferingResponse = (
	overrides: Partial<AdminOfferingResponse> = {}
): AdminOfferingResponse => ({
	id: 11,
	course_id: 5,
	program_id: 2,
	year_level_id: 3,
	semester: '1st',
	academic_year: '2025-2026',
	sessions_per_week: 2,
	semester_weeks: 18,
	schedule_days: 'MW',
	schedule_start_time: '08:00',
	schedule_end_time: '09:00',
	session_types: [],
	components: [],
	classroom_name: null,
	classroom_lat: null,
	classroom_lng: null,
	default_present_window_minutes: null,
	default_late_window_minutes: null,
	default_classroom_radius_meters: null,
	enrolled_count: 0,
	is_active: true,
	created_at: '2026-01-01T00:00:00Z',
	updated_at: '2026-01-01T00:00:00Z',
	...overrides
});

beforeEach(() => {
	vi.clearAllMocks();
});

describe('admin student service', () => {
	it('lists students with wire params, defaults and an abort signal', async () => {
		const controller = new AbortController();
		mockedGet.mockResolvedValueOnce({
			items: [makeStudentResponse({ section: 'A', claim_status: 'Unclaimed' })],
			total: 1,
			page: 2,
			size: 10
		});

		const result = await listStudents(
			{
				search: 'jane',
				program_id: 2,
				year_level_id: 3,
				section: 'A',
				is_active: false,
				sort_by: 'last_name',
				sort_dir: 'asc',
				page: 2,
				size: 10
			},
			{ signal: controller.signal }
		);

		expect(mockedGet).toHaveBeenCalledWith(
			'adminStudents',
			{
				search: 'jane',
				program_id: '2',
				year_level_id: '3',
				section: 'A',
				is_active: 'false',
				sort_by: 'last_name',
				sort_dir: 'asc',
				page: '2',
				size: '10'
			},
			undefined,
			{ signal: controller.signal }
		);
		expect(result.items[0]).toMatchObject({
			id: 1,
			studentId: '2024-0001',
			firstName: 'Jane',
			middleName: undefined,
			section: 'A',
			programCode: 'BSCS',
			yearLevelLabel: '1st Year',
			claimStatus: 'Unclaimed',
			scanCount: 4,
			faceEnrolledAt: undefined,
			faceEmbeddingVersion: undefined
		});
		expect(result).toMatchObject({ total: 1, page: 2, size: 10 });
	});

	it('falls back to page 1 / size 20 and empty collections', async () => {
		mockedGet.mockResolvedValueOnce({});

		const result = await listStudents();

		expect(mockedGet).toHaveBeenCalledWith('adminStudents', { page: '1', size: '20' }, undefined, undefined);
		expect(result).toEqual({ items: [], total: 0, page: 1, size: 20 });
	});

	it('reads the detail route and surfaces detail-only face fields', async () => {
		const detail: AdminStudentDetailResponse = {
			...makeStudentResponse(),
			face_enrolled_at: '2026-02-02T00:00:00Z',
			face_embedding_version: 3
		};
		mockedGet.mockResolvedValueOnce(detail);

		const student = await getStudent(1);

		expect(mockedGet).toHaveBeenCalledWith('adminStudentDetail', undefined, '/1');
		expect(student.faceEnrolledAt).toBe('2026-02-02T00:00:00Z');
		expect(student.faceEmbeddingVersion).toBe(3);
	});

	it('creates, updates, toggles and hard-deletes through the bare collection url', async () => {
		mockedPost.mockResolvedValueOnce(makeStudentResponse());
		mockedPatch.mockResolvedValue(makeStudentResponse({ is_active: false }));
		mockedDel.mockResolvedValueOnce(undefined);

		await createStudent({
			student_id: '2024-0001',
			first_name: 'Jane',
			last_name: 'Doe',
			email: 'jane@example.edu',
			program_id: 2,
			year_level_id: 3,
			section: 'A'
		});
		expect(mockedPost).toHaveBeenCalledWith('adminStudentCreate', {
			student_id: '2024-0001',
			first_name: 'Jane',
			last_name: 'Doe',
			email: 'jane@example.edu',
			program_id: 2,
			year_level_id: 3,
			section: 'A'
		});

		await updateStudent(1, { section: 'B' });
		expect(mockedPatch).toHaveBeenCalledWith('adminStudentDetail', { section: 'B' }, undefined, '/1');

		const archived = await setStudentActive(1, false);
		expect(mockedPatch).toHaveBeenLastCalledWith(
			'adminStudentDetail',
			{ is_active: false },
			undefined,
			'/1'
		);
		expect(archived.isActive).toBe(false);

		await hardDeleteStudent(1);
		expect(mockedDel).toHaveBeenCalledWith('adminStudentDetail', undefined, '/1/archive');
	});

	it('imports a CSV as multipart and falls back to a static template when the server is unreachable', async () => {
		const file = new File(['student_id\n'], 'students.csv', { type: 'text/csv' });
		mockedPostForm.mockResolvedValueOnce({ created: 1, updated: 0, errors: [] });

		await importStudents(file);

		const [, form] = mockedPostForm.mock.calls[0];
		expect(mockedPostForm.mock.calls[0][0]).toBe('adminStudentImport');
		expect(form).toBeInstanceOf(FormData);
		expect((form as FormData).get('file')).toBe(file);

		mockedGetText.mockResolvedValueOnce('student_id,first_name\n');
		await expect(downloadStudentTemplate()).resolves.toBe('student_id,first_name\n');
		expect(mockedGetText).toHaveBeenCalledWith(TEXT_EXPORTS.studentTemplate);

		mockedGetText.mockRejectedValueOnce(new Error('offline'));
		await expect(downloadStudentTemplate()).resolves.toBe(
			'student_id,first_name,middle_name,last_name,email,program_code,section,year_level\n'
		);
	});
});

describe('admin professor service', () => {
	it('lists professors, deduping repeat offerings and mapping camelCase identity', async () => {
		mockedGet.mockResolvedValueOnce({
			items: [
				makeProfessorResponse({
					assigned_courses: [
						{ offering_id: 11, course_code: 'CS101' },
						{ offering_id: 11, course_code: 'CS101' },
						{ offering_id: 12, course_code: 'CS102' }
					]
				})
			],
			total: 1,
			page: 1,
			size: 20
		});

		const result = await listProfessors({ search: 'ada', department: 'CS', is_active: true });

		expect(mockedGet).toHaveBeenCalledWith('adminProfessors', {
			search: 'ada',
			department: 'CS',
			is_active: 'true',
			page: '1',
			size: '20'
		});
		expect(result.items[0].firstName).toBe('Ada');
		expect(result.items[0].middleName).toBeUndefined();
		expect(result.items[0].claimStatus).toBe('Claimed');
		expect(result.items[0].assigned_courses).toEqual([
			{ offering_id: 11, course_code: 'CS101' },
			{ offering_id: 12, course_code: 'CS102' }
		]);
	});

	it('reads detail, updates, toggles and hard-deletes a professor', async () => {
		mockedGet.mockResolvedValueOnce(makeProfessorResponse());
		mockedPatch.mockResolvedValue(makeProfessorResponse({ is_active: false }));
		mockedDel.mockResolvedValueOnce(undefined);

		await getProfessor(7);
		expect(mockedGet).toHaveBeenCalledWith('adminProfessorDetail', undefined, '/7');

		await updateProfessor(7, { department: 'Math' });
		expect(mockedPatch).toHaveBeenCalledWith(
			'adminProfessorDetail',
			{ department: 'Math' },
			undefined,
			'/7'
		);

		await setProfessorActive(7, false);
		expect(mockedPatch).toHaveBeenLastCalledWith(
			'adminProfessorDetail',
			{ is_active: false },
			undefined,
			'/7'
		);

		await hardDeleteProfessor(7);
		expect(mockedDel).toHaveBeenCalledWith('adminProfessorDetail', undefined, '/7/archive');
	});

	it('imports a roster and serves the static professor template without a server probe', async () => {
		const file = new File(['first_name\n'], 'professors.csv', { type: 'text/csv' });
		mockedPostForm.mockResolvedValueOnce({ created: 1, updated: 0, errors: [] });

		await importProfessors(file);
		expect(mockedPostForm.mock.calls[0][0]).toBe('adminProfessorImport');
		const form = mockedPostForm.mock.calls[0][1] as FormData;
		expect(form.get('file')).toBe(file);

		await expect(downloadProfessorTemplate()).resolves.toBe(
			'first_name,middle_name,last_name,email,department\n'
		);
		expect(mockedGetText).not.toHaveBeenCalled();
	});
});

describe('admin user service', () => {
	it('normalizes nullable wire fields to undefined', () => {
		expect(toAdminUser(makeUserResponse())).toEqual({
			id: 9,
			email: undefined,
			role: 'admin',
			firstName: undefined,
			lastName: undefined,
			isActive: true,
			mustChangePassword: false,
			lastLogin: undefined,
			createdAt: '2026-01-01T00:00:00Z'
		});
	});

	it('lists users with filters and creates one returning the one-time password', async () => {
		mockedGet.mockResolvedValueOnce({
			items: [makeUserResponse({ email: 'admin@example.edu', first_name: 'Root' })],
			total: 1,
			page: 1,
			size: 20
		});
		const createResponse: AdminUserCreateResponse = {
			...makeUserResponse({ role: 'super_admin' }),
			temp_password: 'Temp!1234'
		};
		mockedPost.mockResolvedValueOnce(createResponse);

		const list = await listUsers({ search: 'root', role: 'super_admin', is_active: true });
		expect(mockedGet).toHaveBeenCalledWith('adminUsers', {
			search: 'root',
			role: 'super_admin',
			is_active: 'true',
			page: '1',
			size: '20'
		});
		expect(list.items[0]).toMatchObject({ email: 'admin@example.edu', firstName: 'Root' });

		const created = await createUser({
			email: 'new@example.edu',
			role: 'admin',
			first_name: 'New',
			last_name: 'Admin'
		});
		expect(mockedPost).toHaveBeenCalledWith('adminUserCreate', {
			email: 'new@example.edu',
			role: 'admin',
			first_name: 'New',
			last_name: 'Admin'
		});
		expect(created).toMatchObject({ tempPassword: 'Temp!1234', user: { role: 'super_admin' } });
	});

	it('deactivates and reactivates by id', async () => {
		mockedPatch.mockResolvedValue(undefined);

		await deactivateUser(9);
		expect(mockedPatch).toHaveBeenCalledWith('adminUserDeactivate', undefined, undefined, '/9/deactivate');

		await reactivateUser(9);
		expect(mockedPatch).toHaveBeenLastCalledWith(
			'adminUserReactivate',
			undefined,
			undefined,
			'/9/reactivate'
		);
	});

	it('routes the three resets to their own endpoints and returns the temp password', async () => {
		mockedPost.mockResolvedValue({ temp_password: 'Reset!1234' });

		await expect(resetUserPassword(9)).resolves.toBe('Reset!1234');
		expect(mockedPost).toHaveBeenLastCalledWith(
			'adminUserResetPassword',
			undefined,
			undefined,
			'/9/reset-password'
		);

		await resetStudentPassword(1);
		expect(mockedPost).toHaveBeenLastCalledWith(
			'adminStudentResetPassword',
			undefined,
			undefined,
			'/1/reset-password'
		);

		await resetProfessorPassword(7);
		expect(mockedPost).toHaveBeenLastCalledWith(
			'adminProfessorResetPassword',
			undefined,
			undefined,
			'/7/reset-password'
		);
	});
});

describe('admin lockout service', () => {
	it('maps the status view model', async () => {
		mockedGet.mockResolvedValueOnce(
			makeLockoutResponse({
				email: 'locked@example.edu',
				locked_at: '2026-01-01T00:00:00Z',
				locked_until: '2026-01-01T00:05:00Z',
				remaining_minutes: 3,
				last_lockout_at: '2026-01-01T00:00:00Z',
				override_until: '2026-01-01T01:00:00Z',
				override_remaining_minutes: 60
			})
		);

		const status = await getLockoutStatus(9);

		expect(mockedGet).toHaveBeenCalledWith('adminUserLockoutStatus', undefined, '/9/lockout');
		expect(status).toEqual({
			userId: 9,
			email: 'locked@example.edu',
			role: 'admin',
			isLocked: true,
			isPermanentlyLocked: false,
			lockedAt: '2026-01-01T00:00:00Z',
			lockoutLevel: 2,
			lockoutDurationMinutes: 5,
			lockedUntil: '2026-01-01T00:05:00Z',
			remainingMinutes: 3,
			lastLockoutAt: '2026-01-01T00:00:00Z',
			overrideUntil: '2026-01-01T01:00:00Z',
			overrideRemainingMinutes: 60
		});
	});

	it('posts each override mutation with its reason and suffix', async () => {
		mockedPost.mockResolvedValue(undefined);

		await releaseLockout(9, 'verified by phone');
		expect(mockedPost).toHaveBeenLastCalledWith(
			'adminUserLockoutRelease',
			{ reason: 'verified by phone' },
			undefined,
			'/9/lockout/release'
		);

		await resetLockoutCounter(9, 'counter cleared');
		expect(mockedPost).toHaveBeenLastCalledWith(
			'adminUserLockoutResetCounter',
			{ reason: 'counter cleared' },
			undefined,
			'/9/lockout/reset-counter'
		);

		await grantLockoutOverride(9, 30, 'travel');
		expect(mockedPost).toHaveBeenLastCalledWith(
			'adminUserLockoutOverride',
			{ duration_minutes: 30, reason: 'travel' },
			undefined,
			'/9/lockout/override'
		);

		await revokeLockoutOverride(9, 'back home');
		expect(mockedPost).toHaveBeenLastCalledWith(
			'adminUserLockoutOverrideRevoke',
			{ reason: 'back home' },
			undefined,
			'/9/lockout/override/revoke'
		);
	});
});

describe('admin face enrollment service', () => {
	it('reads status and maps the optional timestamps', async () => {
		mockedGet.mockResolvedValueOnce({
			enrolled: true,
			face_enrolled_at: '2026-01-01T00:00:00Z',
			face_embedding_version: 4
		});

		await expect(getFaceEnrollmentStatus(1)).resolves.toEqual({
			enrolled: true,
			faceEnrolledAt: '2026-01-01T00:00:00Z',
			faceEmbeddingVersion: 4
		});
		expect(mockedGet).toHaveBeenCalledWith('adminFaceEnrollmentStatus', undefined, '/1');

		mockedGet.mockResolvedValueOnce({ enrolled: false });
		await expect(getFaceEnrollmentStatus(1)).resolves.toEqual({
			enrolled: false,
			faceEnrolledAt: undefined,
			faceEmbeddingVersion: undefined
		});
	});

	it('uploads the three photos as multipart and revokes by suffix', async () => {
		const front = new File(['f'], 'front.jpg', { type: 'image/jpeg' });
		const left = new File(['l'], 'left.jpg', { type: 'image/jpeg' });
		const right = new File(['r'], 'right.jpg', { type: 'image/jpeg' });
		mockedPostForm.mockResolvedValueOnce({
			student_id: 1,
			face_enrolled_at: '2026-01-01T00:00:00Z',
			face_embedding_version: 1
		});

		const result = await uploadFaceEnrollment(1, { front, left, right });

		expect(mockedPostForm.mock.calls[0][0]).toBe('adminFaceEnrollmentUpload');
		const form = mockedPostForm.mock.calls[0][1] as FormData;
		expect(form.get('front')).toBe(front);
		expect(form.get('left')).toBe(left);
		expect(form.get('right')).toBe(right);
		expect(mockedPostForm.mock.calls[0][3]).toBe('/1');
		expect(result.studentId).toBe(1);

		mockedDel.mockResolvedValueOnce(undefined);
		await revokeFaceEnrollment(1);
		expect(mockedDel).toHaveBeenCalledWith('adminFaceEnrollmentRevoke', undefined, '/1');
	});
});

describe('admin offerings service', () => {
	it('maps session types, components and inheritable defaults', async () => {
		mockedGet.mockResolvedValueOnce({
			items: [
				makeOfferingResponse({
					session_types: ['lecture', 'lab'],
					default_present_window_minutes: 15,
					default_late_window_minutes: 10,
					default_classroom_radius_meters: 40,
					enrolled_count: 32,
					classroom_name: 'Room 1'
				}),
				makeOfferingResponse({ id: 12, session_types: [], course_type: 'lab' }),
				makeOfferingResponse({ id: 13, session_types: [] })
			],
			total: 3,
			page: 1,
			size: 50
		});

		const result = await listOfferings({ program_id: 2, year_level_id: 3, semester: '1st', course_id: 5 });

		expect(mockedGet).toHaveBeenCalledWith('adminOfferings', {
			program_id: '2',
			year_level_id: '3',
			semester: '1st',
			course_id: '5',
			page: '1',
			size: '50'
		});

		const [full, legacyLab, legacyDefault] = result.items;
		expect(full.courseType).toBe('lecture');
		expect(full.sessionTypes).toEqual(['lecture', 'lab']);
		expect(full.components).toEqual([]);
		expect(full.classroomName).toBe('Room 1');
		expect(full.presentWindowMinutes).toBe(15);
		expect(full.enrolledCount).toBe(32);

		expect(legacyLab.courseType).toBe('lab');
		expect(legacyLab.sessionTypes).toEqual(['lab']);

		expect(legacyDefault.courseType).toBe('lecture');
		expect(legacyDefault.sessionTypes).toEqual(['lecture']);
		expect(legacyDefault.defaultClassroomRadiusMeters).toBeNull();
		expect(legacyDefault.enrolledCount).toBe(0);
	});
});
