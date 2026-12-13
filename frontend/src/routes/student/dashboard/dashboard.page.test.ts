import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import type { TodayScheduleEntryResponse } from '$lib/shared/types';

const state = vi.hoisted(() => ({
	studentState: {
		student: { firstName: 'John' },
		dashboard: {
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
		state.studentState.dashboard.today_schedule = [];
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
});
