import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import type { TodayScheduleEntryResponse } from '$lib/shared/types';
import { CLOCK_TICK_MS } from '$lib/shared/utils/schedule';

const state = vi.hoisted(() => ({
	studentState: {
		student: { firstName: 'John' },
		dashboard: {
			timezone: 'UTC',
			current_time: '2026-12-14T09:15:00Z',
			compliance_rate: 0.85,
			scans_today: 3,
			total_scans: 42,
			today_schedule: [] as TodayScheduleEntryResponse[],
			recent_activity: []
		},
		loading: false,
		error: null as string | null
	}
}));

vi.mock('$lib/features/student/store.svelte', () => ({
	studentState: state.studentState,
	initStudent: vi.fn(),
	complianceRate: () => 85,
	hasDashboardData: () => true,
	scansToday: () => 3,
	totalScans: () => 42
}));

import Page from './+page.svelte';

const entry = (
	overrides: Partial<TodayScheduleEntryResponse> = {}
): TodayScheduleEntryResponse => ({
	offering_id: 1,
	course_code: 'CS101',
	course_name: 'Software Engineering 1',
	schedule_days: 'MWF',
	schedule_start_time: '09:00:00',
	schedule_end_time: '10:30:00',
	classroom_name: 'Room 301',
	professor_name: 'John Smith',
	status: 'upcoming',
	...overrides
});

describe('student dashboard Today\'s Schedule', () => {
	beforeEach(() => {
		state.studentState.dashboard.timezone = 'UTC';
		state.studentState.dashboard.current_time = '2026-12-14T09:15:00Z';
		state.studentState.dashboard.today_schedule = [];
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('shows the exact empty-state copy for a day without classes', () => {
		render(Page);

		expect(screen.getByText('No classes scheduled for today.')).toBeInTheDocument();
	});

	it('renders each class with its wall-clock time and status label', () => {
		state.studentState.dashboard.today_schedule = [
			entry({
				offering_id: 1,
				course_code: 'CS101',
				schedule_start_time: '08:00:00',
				schedule_end_time: '09:00:00',
				status: 'completed'
			}),
			entry({
				offering_id: 2,
				course_code: 'MATH202',
				course_name: 'Calculus 2',
				classroom_name: null,
				schedule_start_time: '09:00:00',
				schedule_end_time: '10:30:00',
				status: 'in_progress'
			}),
			entry({
				offering_id: 3,
				course_code: 'PHYS101',
				course_name: 'Physics 1',
				schedule_start_time: '13:00:00',
				schedule_end_time: '14:30:00',
				status: 'upcoming'
			})
		];

		render(Page);

		const rows = screen.getAllByRole('listitem');
		expect(rows).toHaveLength(3);
		expect(rows.map((row) => row.textContent)).toEqual([
			expect.stringContaining('Completed'),
			expect.stringContaining('In progress'),
			expect.stringContaining('Upcoming')
		]);
		expect(rows[0]).toHaveTextContent('CS101');
		expect(rows[0]).toHaveTextContent('8:00 AM–9:00 AM');
		expect(rows[0]).toHaveTextContent('Room 301');
		expect(rows[1]).toHaveTextContent('MATH202');
		expect(rows[2]).toHaveTextContent('PHYS101');
	});

	it('renders the header date in the institution timezone', () => {
		state.studentState.dashboard.timezone = 'Asia/Manila';
		// 23:30 UTC on the 14th is 07:30 on Tuesday the 15th in Manila.
		state.studentState.dashboard.current_time = '2026-12-14T23:30:00Z';

		render(Page);

		expect(screen.getByText(/December 15, 2026/)).toBeInTheDocument();
		expect(screen.queryByText(/December 14, 2026/)).not.toBeInTheDocument();
	});

	it('flips a class from upcoming to in progress at the start boundary', async () => {
		vi.useFakeTimers();
		state.studentState.dashboard.current_time = '2026-12-14T08:59:45Z';
		state.studentState.dashboard.today_schedule = [
			entry({ schedule_start_time: '09:00:00', schedule_end_time: '10:00:00' })
		];

		render(Page);
		await tick();
		expect(screen.getByText('Upcoming')).toBeInTheDocument();

		await vi.advanceTimersByTimeAsync(CLOCK_TICK_MS);
		await tick();

		expect(screen.getByText('In progress')).toBeInTheDocument();
	});

	it('flips a class from in progress to completed at the end boundary', async () => {
		vi.useFakeTimers();
		state.studentState.dashboard.current_time = '2026-12-14T09:59:45Z';
		state.studentState.dashboard.today_schedule = [
			entry({ schedule_start_time: '09:00:00', schedule_end_time: '10:00:00' })
		];

		render(Page);
		await tick();
		expect(screen.getByText('In progress')).toBeInTheDocument();

		await vi.advanceTimersByTimeAsync(CLOCK_TICK_MS);
		await tick();

		expect(screen.getByText('Completed')).toBeInTheDocument();
	});

	it('ignores a skewed device clock', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2020-01-01T00:00:00Z'));

		render(Page);

		expect(screen.getByText(/December 14, 2026/)).toBeInTheDocument();
		expect(screen.queryByText(/January 1, 2020/)).not.toBeInTheDocument();
	});

	it('keeps statuses on the institution clock when the device clock is skewed', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2020-01-01T00:00:00Z'));
		state.studentState.dashboard.current_time = '2026-12-14T09:15:00Z';
		state.studentState.dashboard.today_schedule = [
			entry({ schedule_start_time: '09:00:00', schedule_end_time: '10:00:00' })
		];

		render(Page);

		expect(screen.getByText('In progress')).toBeInTheDocument();
		expect(screen.queryByText('Upcoming')).not.toBeInTheDocument();
		expect(screen.queryByText('Completed')).not.toBeInTheDocument();
	});

	it('keeps the server labels after midnight instead of resurrecting yesterday', async () => {
		vi.useFakeTimers();
		state.studentState.dashboard.current_time = '2026-12-14T23:59:45Z';
		state.studentState.dashboard.today_schedule = [
			entry({
				schedule_start_time: '23:00:00',
				schedule_end_time: '23:59:00',
				status: 'completed'
			})
		];

		render(Page);
		await tick();
		expect(screen.getByText('Completed')).toBeInTheDocument();

		// Cross midnight in the institution's zone: the response's schedule
		// still describes the 14th, so the rows must not be re-labelled against
		// the 15th's minute-of-day (which would read "Upcoming").
		await vi.advanceTimersByTimeAsync(CLOCK_TICK_MS);
		await tick();

		expect(screen.getByText('Completed')).toBeInTheDocument();
		expect(screen.queryByText('Upcoming')).not.toBeInTheDocument();
	});

	it('clears the status ticker on unmount', () => {
		vi.useFakeTimers();
		const clearSpy = vi.spyOn(window, 'clearInterval');

		const { unmount } = render(Page);
		unmount();

		expect(clearSpy).toHaveBeenCalled();
		clearSpy.mockRestore();
	});
});
