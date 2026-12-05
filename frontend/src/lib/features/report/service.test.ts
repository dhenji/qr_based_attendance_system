import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get, isMockMode, postText, TEXT_EXPORTS } from '$lib/api/client';
import { PROFESSOR_COURSES } from '$lib/features/professor/mock';
import { initProfessorCourses, professorState } from '$lib/features/professor/store.svelte';
import { listSessionHistory, type SessionHistoryRow } from '$lib/features/session/service';
import { REPORT_SESSIONS } from '$lib/features/report/mock';
import type { ProfessorCourseSummary } from '$lib/shared/types';
import {
	buildCsv,
	COMPARISON_PAGE_SIZE,
	defaultReportRange,
	fetchProfessorReportsCsv,
	getAllCoursesReport,
	getComparisonReport,
	getReportFilterOptions,
	getTrendsReport,
	initReportDirectory,
	toReportDirectory,
	type ReportCourseDir,
	type ReportFilters
} from './service';

vi.mock('$lib/api/client', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/api/client')>();
	return {
		...actual,
		get: vi.fn(),
		isMockMode: vi.fn(),
		postText: vi.fn()
	};
});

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

vi.mock('$lib/features/session/service', () => ({
	listSessionHistory: vi.fn()
}));

const mockedGet = vi.mocked(get);
const mockedIsMockMode = vi.mocked(isMockMode);
const mockedPostText = vi.mocked(postText);
const mockedInitCourses = vi.mocked(initProfessorCourses);
const mockedListHistory = vi.mocked(listSessionHistory);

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
	enrolledCount: 10,
	scheduleOk: true,
	scheduleDays: 'MWF',
	scheduleStartTime: '08:00',
	scheduleEndTime: '09:00',
	classroomName: null,
	classroomLat: null,
	classroomLng: null,
	defaultPresentWindowMinutes: 15,
	defaultLateWindowMinutes: 15,
	defaultClassroomRadiusMeters: null,
	sessionTypes: ['lecture'],
	components: [],
	nextSessionDate: null,
	nextSessionStart: null,
	nextSessionEnd: null,
	...overrides
});

const makeDirectoryEntry = (overrides: Partial<ReportCourseDir> = {}): ReportCourseDir => ({
	offeringId: 10,
	courseId: 5,
	courseCode: 'CS101',
	courseName: 'Intro to CS',
	programCode: 'BSCS',
	yearLevelLabel: '1st Year',
	section: 'A',
	enrolledCount: 10,
	...overrides
});

const makeHistoryRow = (overrides: Partial<SessionHistoryRow> = {}): SessionHistoryRow => ({
	id: 1,
	offering_id: 10,
	session_type: 'lecture',
	course_code: 'CS101',
	course_name: 'Intro to CS',
	section: 'A',
	session_code: 'S-1',
	created_at: '2026-01-07T08:00:00Z',
	expires_at: null,
	scheduled_end_time: '2026-01-07T09:00:00Z',
	present_count: 6,
	late_count: 1,
	absent_count: 2,
	enrolled_count: 10,
	compliance_rate: 0.6,
	participation_rate: 0.8,
	status: 'closed',
	...overrides
});

const makeFilters = (overrides: Partial<ReportFilters> = {}): ReportFilters => ({
	program: 'All',
	year: 'All',
	course: 'All',
	section: 'All',
	from: '2026-01-01',
	to: '2026-01-31',
	granularity: 'daily',
	metric: 'compliance',
	...overrides
});

const historyPage = (items: SessionHistoryRow[], total = items.length) => ({
	items,
	total,
	page: 1,
	size: 100,
	avg_compliance: 0,
	total_sessions: total,
	avg_scope: 'page' as const
});

beforeEach(() => {
	vi.clearAllMocks();
	mockedIsMockMode.mockReturnValue(false);
	mockedInitCourses.mockResolvedValue(undefined);
	mockedListHistory.mockResolvedValue(historyPage([]));
	professorState.courses = [];
	professorState.coursesError = null;
});

afterEach(() => {
	vi.useRealTimers();
});

describe('toReportDirectory', () => {
	it('expands each offering by section and falls back to an em dash', () => {
		const directory = toReportDirectory([
			makeCourse({ offeringId: 10, sections: ['A', 'B'] }),
			makeCourse({ offeringId: 11, courseId: 6, sections: [] })
		]);

		expect(directory).toHaveLength(3);
		expect(directory.map((entry) => entry.section)).toEqual(['A', 'B', '—']);
		expect(directory[0]).toMatchObject({
			offeringId: 10,
			courseId: 5,
			courseCode: 'CS101',
			courseName: 'Intro to CS',
			programCode: 'BSCS',
			yearLevelLabel: '1st Year',
			enrolledCount: 10
		});
	});
});

describe('defaultReportRange', () => {
	it('returns inclusive local date keys ending today', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 2, 15, 23, 30));

		expect(defaultReportRange()).toEqual({ from: '2026-02-14', to: '2026-03-15' });
		expect(defaultReportRange(1)).toEqual({ from: '2026-03-15', to: '2026-03-15' });
	});
});

describe('getReportFilterOptions', () => {
	it('dedupes and sorts programs, years, courses and sections', () => {
		const options = getReportFilterOptions([
			makeDirectoryEntry({ programCode: 'BSIT', courseCode: 'IT201', courseName: 'Networks' }),
			makeDirectoryEntry({ courseCode: 'CS101', courseName: 'Intro to CS' }),
			makeDirectoryEntry({ offeringId: 11, section: 'B', yearLevelLabel: '2nd Year' }),
			makeDirectoryEntry({ offeringId: 12, courseCode: 'CS101', courseName: 'Duplicate name' })
		]);

		expect(options.programs).toEqual(['BSCS', 'BSIT']);
		expect(options.years).toEqual(['1st Year', '2nd Year']);
		expect(options.courses).toEqual([
			{ code: 'CS101', name: 'Intro to CS' },
			{ code: 'IT201', name: 'Networks' }
		]);
		expect(options.sections).toEqual(['A', 'B']);
	});

	it('returns empty lists for an empty directory', () => {
		expect(getReportFilterOptions()).toEqual({
			programs: [],
			years: [],
			courses: [],
			sections: []
		});
	});
});

describe('initReportDirectory', () => {
	it('returns the mock fixture in mock mode without warming courses', async () => {
		mockedIsMockMode.mockReturnValue(true);

		const result = await initReportDirectory();

		expect(result.live).toBe(false);
		expect(result.directory).toBe(PROFESSOR_COURSES);
		expect(mockedInitCourses).not.toHaveBeenCalled();
	});

	it('warms an empty course store and maps the live directory', async () => {
		professorState.courses = [];
		mockedInitCourses.mockImplementation(async () => {
			professorState.courses = [makeCourse()];
		});

		const result = await initReportDirectory();

		expect(mockedInitCourses).toHaveBeenCalledTimes(1);
		expect(result.live).toBe(true);
		expect(result.directory).toEqual([makeDirectoryEntry()]);
	});

	it('does not re-warm a populated store and reports a failed load as empty', async () => {
		professorState.courses = [makeCourse()];
		await initReportDirectory();
		expect(mockedInitCourses).not.toHaveBeenCalled();

		professorState.courses = [];
		professorState.coursesError = 'offline';
		const failed = await initReportDirectory();
		expect(failed).toEqual({ directory: [], live: false });
		expect(mockedInitCourses).not.toHaveBeenCalled();
	});
});

describe('getAllCoursesReport', () => {
	it('prefers the live aggregate, labelling buckets from their date', async () => {
		mockedGet.mockResolvedValueOnce({
			items: [
				{ date: '2026-01-19', total_sessions: 2, total_students: 20, compliance_rate: 0.5, participation_rate: 0.7 },
				{ date: '2026-01-05', total_sessions: 1, total_students: 10, compliance_rate: 0.9, participation_rate: 1 }
			],
			avg_compliance: 0.7,
			avg_participation: 0.85
		});

		const result = await getAllCoursesReport(
			makeFilters({ granularity: 'weekly', session_type: 'lab', from: '2026-01-31', to: '2026-01-01' })
		);

		expect(mockedGet).toHaveBeenCalledWith('professorReportsAllCourses', {
			granularity: 'weekly',
			date_from: '2026-01-01',
			date_to: '2026-01-31',
			session_type: 'lab'
		});
		expect(result.items.map((item) => item.key)).toEqual(['2026-01-05', '2026-01-19']);
		expect(result.items[0].date).toBe('2026-01-05');
		expect(result.items[0].label).toBeTruthy();
		expect(result.total_sessions).toBe(3);
		expect(result.total_students).toBe(30);
		expect(result.avg_compliance).toBe(0.7);
		expect(result.avg_participation).toBe(0.85);
		expect(result.meta).toEqual({ dataSource: 'live', truncated: false });
		expect(mockedListHistory).not.toHaveBeenCalled();
	});

	it('derives buckets from session history when the aggregate fails', async () => {
		mockedGet.mockRejectedValueOnce(new Error('404'));
		mockedListHistory.mockResolvedValueOnce(
			historyPage([
				makeHistoryRow({ id: 1, created_at: '2026-01-07T08:00:00Z' }),
				makeHistoryRow({ id: 2, created_at: '2026-01-14T08:00:00Z' })
			])
		);

		const result = await getAllCoursesReport(makeFilters({ granularity: 'monthly' }));

		expect(mockedListHistory).toHaveBeenCalledWith({
			from: '2026-01-01',
			to: '2026-01-31',
			page: 1,
			size: 100,
			sortBy: 'date',
			sortDir: 'desc',
			sessionType: undefined
		});
		expect(result.items).toHaveLength(1);
		expect(result.items[0]).toMatchObject({
			key: '2026-01',
			date: '2026-01-01',
			total_sessions: 2,
			total_students: 20,
			compliance_rate: 0.6,
			participation_rate: 0.8
		});
		expect(result.total_sessions).toBe(2);
		expect(result.total_students).toBe(20);
		expect(result.avg_compliance).toBe(0.6);
		expect(result.avg_participation).toBe(0.8);
		expect(result.meta).toEqual({ dataSource: 'live', truncated: false });
	});

	it('pages history and flags truncation when the server holds more rows', async () => {
		mockedGet.mockRejectedValueOnce(new Error('offline'));
		mockedListHistory
			.mockResolvedValueOnce(historyPage([makeHistoryRow({ id: 1 })], 5))
			.mockResolvedValueOnce(historyPage([], 5));

		const result = await getAllCoursesReport(makeFilters());

		expect(mockedListHistory).toHaveBeenCalledTimes(2);
		expect(mockedListHistory).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
		expect(result.meta.truncated).toBe(true);
		expect(result.total_sessions).toBe(1);
	});

	it('buckets weekly history from the Monday of each session date', async () => {
		mockedGet.mockRejectedValueOnce(new Error('offline'));
		mockedListHistory.mockResolvedValueOnce(
			historyPage([
				makeHistoryRow({ id: 1, created_at: '2026-01-07T08:00:00Z' }),
				makeHistoryRow({ id: 2, created_at: '2026-01-08T08:00:00Z' }),
				makeHistoryRow({ id: 3, created_at: '2026-01-14T08:00:00Z' })
			])
		);

		const result = await getAllCoursesReport(makeFilters({ granularity: 'weekly' }));

		expect(result.items.map((item) => item.key)).toEqual(['2026-01-05', '2026-01-12']);
		expect(result.items[0].total_sessions).toBe(2);
		expect(result.items[1].total_sessions).toBe(1);
	});

	it('renders the deterministic demo fixture in mock mode', async () => {
		mockedIsMockMode.mockReturnValue(true);
		const { from, to } = defaultReportRange(120);

		const result = await getAllCoursesReport(makeFilters({ from, to }), []);

		expect(mockedGet).not.toHaveBeenCalled();
		expect(result.total_sessions).toBe(REPORT_SESSIONS.length);
		expect(result.items.length).toBeGreaterThan(0);
		expect(result.meta).toEqual({ dataSource: 'demo', truncated: false });
	});
});

describe('getComparisonReport', () => {
	it('prefers live rows, resolving identity and scoping client-side', async () => {
		mockedGet.mockResolvedValueOnce({
			items: [
				{
					course_id: 5,
					course_code: 'CS101',
					program_id: 2,
					year_level_id: 3,
					program_code: 'BSCS',
					year_level_label: '1st Year',
					compliance_rate: 0.6,
					participation_rate: 0.8,
					total_sessions: 4
				},
				{
					course_id: 99,
					course_code: 'ZZ999',
					program_id: 4,
					year_level_id: 1,
					program_code: '',
					year_level_label: '',
					compliance_rate: 0.1,
					participation_rate: 0.2,
					total_sessions: 1
				}
			],
			total: 5
		});

		const result = await getComparisonReport(
			makeFilters({ program: 'BSCS', granularity: 'monthly' }),
			[makeDirectoryEntry()]
		);

		expect(mockedGet).toHaveBeenCalledWith('professorReportsComparison', {
			granularity: 'monthly',
			date_from: '2026-01-01',
			date_to: '2026-01-31',
			page: '1',
			size: String(COMPARISON_PAGE_SIZE)
		});
		expect(result.items).toHaveLength(1);
		expect(result.items[0]).toMatchObject({
			course_id: 5,
			offering_id: 10,
			course_code: 'CS101',
			course_name: 'Intro to CS',
			program_id: 'BSCS',
			program_code: 'BSCS',
			year_level_id: '1st Year',
			year_level_label: '1st Year',
			section: 'A',
			total_sessions: 4
		});
		expect(result.serverTruncated).toBe(true);
		expect(result.meta).toEqual({ dataSource: 'live', truncated: false });
	});

	it('falls back to per-session grouping when the live route fails', async () => {
		mockedGet.mockRejectedValueOnce(new Error('404'));
		mockedListHistory.mockResolvedValueOnce(
			historyPage([
				makeHistoryRow({ id: 1, offering_id: 10 }),
				makeHistoryRow({ id: 2, offering_id: 10, present_count: 8, late_count: 0 }),
				makeHistoryRow({ id: 3, offering_id: 11, course_code: 'CS102' })
			])
		);

		const result = await getComparisonReport(makeFilters(), [
			makeDirectoryEntry(),
			makeDirectoryEntry({ offeringId: 11, courseId: 6, courseCode: 'CS102' })
		]);

		expect(result.items).toHaveLength(2);
		expect(result.items[0]).toMatchObject({
			offering_id: 10,
			course_id: 5,
			course_code: 'CS101',
			total_sessions: 2,
			compliance_rate: 0.7,
			participation_rate: 0.8
		});
		expect(result.items[1]).toMatchObject({ offering_id: 11, total_sessions: 1 });
		expect(result.serverTruncated).toBe(false);
		expect(result.meta).toEqual({ dataSource: 'live', truncated: false });
	});

	it('groups the demo fixture by offering in mock mode', async () => {
		mockedIsMockMode.mockReturnValue(true);
		const { from, to } = defaultReportRange(120);

		const result = await getComparisonReport(makeFilters({ from, to }), []);

		expect(mockedListHistory).not.toHaveBeenCalled();
		expect(result.items.length).toBeGreaterThan(0);
		expect(result.items.map((item) => item.offering_id).sort((a, b) => a - b)).toEqual(
			[...new Set(REPORT_SESSIONS.map((session) => session.offeringId))].sort((a, b) => a - b)
		);
		expect(result.meta).toEqual({ dataSource: 'demo', truncated: false });
	});
});

describe('getTrendsReport', () => {
	it('prefers the live series, labelling cohorts and sorting by date then offering', async () => {
		mockedGet.mockResolvedValueOnce({
			items: [
				{ date: '2026-01-19', course_id: 5, course_code: 'CS101', rate: 0.9 },
				{ date: '2026-01-05', course_id: 99, course_code: 'ZZ999', rate: 0.3 },
				{ date: '2026-01-05', course_id: 5, course_code: 'CS101', rate: 0.6 }
			]
		});

		const result = await getTrendsReport(
			makeFilters({ course: 'CS101', granularity: 'weekly', session_type: 'lecture' }),
			[makeDirectoryEntry()]
		);

		expect(mockedGet).toHaveBeenCalledWith('professorReportsTrends', {
			metric: 'compliance',
			granularity: 'weekly',
			date_from: '2026-01-01',
			date_to: '2026-01-31',
			course_ids: ['5'],
			session_type: 'lecture'
		});
		expect(result.items.map((item) => [item.date, item.offering_id])).toEqual([
			['2026-01-05', 10],
			['2026-01-05', 99],
			['2026-01-19', 10]
		]);
		expect(result.items[0].cohort).toBe('BSCS·1st Year CS101 · Section A');
		expect(result.items[1].cohort).toBe('ZZ999');
		expect(result.metric).toBe('compliance');
		expect(result.meta).toEqual({ dataSource: 'live', truncated: false });
	});

	it('omits course_ids unless a single course is selected', async () => {
		mockedGet.mockResolvedValue({ items: [] });

		await getTrendsReport(makeFilters(), [makeDirectoryEntry()]);

		expect(mockedGet).toHaveBeenCalledWith(
			'professorReportsTrends',
			expect.not.objectContaining({ course_ids: expect.anything() })
		);
	});

	it('derives per-offering buckets from history with the selected metric', async () => {
		mockedGet.mockRejectedValue(new Error('offline'));
		mockedListHistory.mockResolvedValue(
			historyPage([
				makeHistoryRow({ id: 1, created_at: '2026-01-07T08:00:00Z' }),
				makeHistoryRow({ id: 2, created_at: '2026-01-08T08:00:00Z' }),
				makeHistoryRow({
					id: 3,
					offering_id: 11,
					course_code: 'CS102',
					created_at: '2026-01-07T10:00:00Z'
				})
			])
		);

		const directory = [makeDirectoryEntry()];
		const compliance = await getTrendsReport(makeFilters(), directory);
		const participation = await getTrendsReport(makeFilters({ metric: 'participation' }), directory);

		expect(compliance.items).toHaveLength(3);
		expect(compliance.items[0]).toMatchObject({
			date: '2026-01-07',
			offering_id: 10,
			course_id: 5,
			course_code: 'CS101',
			cohort: 'BSCS·1st Year CS101 · Section A',
			rate: 0.6
		});
		expect(participation.items[0].rate).toBe(0.8);
		expect(compliance.meta).toEqual({ dataSource: 'live', truncated: false });
	});

	it('returns demo trends in mock mode', async () => {
		mockedIsMockMode.mockReturnValue(true);
		const { from, to } = defaultReportRange(120);

		const result = await getTrendsReport(makeFilters({ from, to }));

		expect(result.items.length).toBeGreaterThan(0);
		for (const point of result.items) {
			expect(point.rate).toBeGreaterThanOrEqual(0);
			expect(point.rate).toBeLessThanOrEqual(1);
			expect(point.cohort).toContain('·');
		}
		expect(result.meta).toEqual({ dataSource: 'demo', truncated: false });
	});
});

describe('CSV export', () => {
	it('escapes commas, quotes and newlines and joins with CRLF', () => {
		const csv = buildCsv(
			['name', 'note', 'rate'],
			[
				['Doe, Jane', 'said "hi"', 0.5],
				['Plain', 'line\nbreak', 1]
			]
		);

		expect(csv).toBe(
			'name,note,rate\r\n"Doe, Jane","said ""hi""",0.5\r\nPlain,"line\nbreak",1'
		);
	});

	it('posts the export body with format=csv', async () => {
		mockedPostText.mockResolvedValueOnce('a,b\r\n1,2');

		await fetchProfessorReportsCsv({
			course_id: 5,
			date_from: '2026-01-01',
			date_to: '2026-01-31',
			statuses: ['present', 'late'],
			session_type: 'lab'
		});

		expect(mockedPostText).toHaveBeenCalledWith(TEXT_EXPORTS.professorReports, {
			format: 'csv',
			course_id: 5,
			date_from: '2026-01-01',
			date_to: '2026-01-31',
			statuses: ['present', 'late'],
			session_type: 'lab'
		});
	});
});
