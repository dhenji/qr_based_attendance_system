import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import type { StudentSchedule } from '$lib/shared/types';
import { CLOCK_TICK_MS } from '$lib/shared/utils/schedule';

const mocks = vi.hoisted(() => ({ getSchedule: vi.fn() }));

vi.mock('$lib/features/student/service', () => ({
	getSchedule: mocks.getSchedule
}));

import Page from './+page.svelte';

const schedule = (): StudentSchedule => ({
	timezone: 'Asia/Manila',
	// 23:30 UTC on Monday the 14th is 07:30 on Tuesday the 15th in Manila.
	currentTime: '2026-12-14T23:30:00Z',
	classes: [
		{
			offeringId: 1,
			courseId: 1,
			courseCode: 'CS101',
			courseName: 'Software Engineering 1',
			programCode: 'BSCS',
			yearLevelLabel: '1st Year',
			semester: '1st Sem',
			scheduleDays: 'T',
			scheduleStartTime: '09:00:00',
			scheduleEndTime: '10:00:00',
			classroomName: 'Room 301',
			professorName: 'John Smith'
		},
		{
			offeringId: 2,
			courseId: 2,
			courseCode: 'MATH202',
			courseName: 'Calculus 2',
			programCode: 'BSCS',
			yearLevelLabel: '1st Year',
			semester: '1st Sem',
			scheduleDays: 'W',
			scheduleStartTime: '08:00:00',
			scheduleEndTime: '09:00:00'
		}
	]
});

describe('student schedule institution clock', () => {
	beforeEach(() => {
		mocks.getSchedule.mockReset();
		mocks.getSchedule.mockResolvedValue(schedule());
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('renders the institution date and highlights the institution day', async () => {
		render(Page);

		expect(await screen.findByText('Tuesday · Today')).toBeInTheDocument();
		expect(screen.getByText(/Tuesday, December 15, 2026/)).toBeInTheDocument();
		expect(screen.queryByText(/December 14, 2026/)).not.toBeInTheDocument();
	});

	it('derives the next class and countdown from institution time', async () => {
		render(Page);

		const label = await screen.findByText('Next class · in 1h 30m');
		expect(label.closest('.next-card')).toHaveTextContent('9:00 AM – 10:00 AM');
	});

	it('ignores a skewed device clock', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2020-01-01T00:00:00Z'));

		render(Page);
		await vi.advanceTimersByTimeAsync(0);
		await tick();

		expect(screen.getByText(/December 15, 2026/)).toBeInTheDocument();
		expect(screen.queryByText(/January 1, 2020/)).not.toBeInTheDocument();
		// The next-class countdown must also ignore the skewed device clock.
		expect(screen.getByText('Next class · in 1h 30m')).toBeInTheDocument();
	});

	it('moves the today highlight at institution midnight', async () => {
		vi.useFakeTimers();
		mocks.getSchedule.mockResolvedValue({
			...schedule(),
			// Monday 23:59:45 in Manila (15:59:45 UTC); the anchored clock
			// crosses into Tuesday in the institution's zone.
			currentTime: '2026-12-14T15:59:45Z'
		});

		render(Page);
		await vi.advanceTimersByTimeAsync(0);
		await tick();

		expect(screen.getByText('Mon')).toHaveClass('is-today');
		expect(screen.getByText('Tue')).not.toHaveClass('is-today');

		await vi.advanceTimersByTimeAsync(CLOCK_TICK_MS);
		await tick();

		expect(screen.getByText('Tue')).toHaveClass('is-today');
		expect(screen.getByText('Mon')).not.toHaveClass('is-today');
	});

	it('clears the clock ticker on unmount', async () => {
		const clearSpy = vi.spyOn(window, 'clearInterval');

		const { unmount } = render(Page);
		await screen.findByText('Tuesday · Today');
		unmount();

		expect(clearSpy).toHaveBeenCalled();
		clearSpy.mockRestore();
	});
});
