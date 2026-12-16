import { describe, it, expect } from 'vitest';
import {
	parseTimeToMinutes,
	distinctDayCount,
	meetingDurationMinutes,
	weeklyMeetingHours,
	weeklyHoursBreakdown,
	weeklyWriteBlocked,
	weeklySessionCount,
	totalExpectedSessions,
	findOverlappingMeetings,
	findDuplicateMeetings,
	dayLabels,
	formatWallClock,
	parseDateOnly,
	formatInZone,
	meetsOn,
	meetingStatusAt,
	anchorClock,
	clockAt,
	zonedClock
} from './schedule';

describe('schedule', () => {
	it('parseTimeToMinutes', () => {
		expect(parseTimeToMinutes('09:30')).toBe(570);
		expect(parseTimeToMinutes('24:00')).toBeNull();
		expect(parseTimeToMinutes('bad')).toBeNull();
	});
	it('distinctDayCount de-dupes', () => {
		expect(distinctDayCount('MWF')).toBe(3);
		expect(distinctDayCount('MM')).toBe(1);
		expect(distinctDayCount('')).toBe(0);
	});
	it('meetingDurationMinutes', () => {
		expect(meetingDurationMinutes('09:00', '10:00')).toBe(60);
		expect(meetingDurationMinutes('10:00', '09:00')).toBeNull();
	});
	it('weeklyMeetingHours sums', () => {
		const rows = [{ schedule_days: 'MWF', schedule_start_time: '09:00', schedule_end_time: '10:00' }];
		expect(weeklyMeetingHours(rows)).toBe(3);
	});
	it('weeklyHoursBreakdown ok/over/under', () => {
		const rows = [{ schedule_days: 'M', schedule_start_time: '09:00', schedule_end_time: '10:00' }];
		const b = weeklyHoursBreakdown(rows, 1);
		expect(b?.status).toBe('ok');
		const over = weeklyHoursBreakdown(rows, 0.5);
		expect(over?.status).toBe('over');
		const under = weeklyHoursBreakdown([], 1);
		expect(under?.status).toBe('under');
		expect(weeklyHoursBreakdown(rows, null)).toBeNull();
	});
	it('weeklyWriteBlocked', () => {
		expect(weeklyWriteBlocked(null, 0.5, 1)).toBe(true);
		expect(weeklyWriteBlocked(0.5, 1, 1)).toBe(false);
		expect(weeklyWriteBlocked(1, 1, 1)).toBe(false);
	});
	it('weeklySessionCount', () => {
		expect(weeklySessionCount([{ schedule_days: 'MWF', schedule_start_time: '09:00', schedule_end_time: '10:00' }])).toBe(3);
	});
	it('totalExpectedSessions', () => {
		expect(totalExpectedSessions('3', '16')).toBe(48);
		expect(totalExpectedSessions('0', '16')).toBeNull();
		expect(totalExpectedSessions('abc', '16')).toBeNull();
	});
	it('findOverlappingMeetings', () => {
		const rows = [
			{ schedule_days: 'M', schedule_start_time: '09:00', schedule_end_time: '10:00' },
			{ schedule_days: 'M', schedule_start_time: '09:30', schedule_end_time: '10:30' }
		];
		const o = findOverlappingMeetings(rows);
		expect(o).toHaveLength(1);
	});
	it('findDuplicateMeetings', () => {
		const rows = [
			{ session_type: 'lecture', schedule_days: 'M', schedule_start_time: '09:00' },
			{ session_type: 'lecture', schedule_days: 'M', schedule_start_time: '09:00' }
		];
		expect(findDuplicateMeetings(rows)).toHaveLength(1);
	});
	it('dayLabels canonical order', () => {
		expect(dayLabels('FMW')).toEqual(['Monday', 'Wednesday', 'Friday']);
	});
	it('meetsOn mirrors the backend day letters', () => {
		// JS weekday: 0 = Sunday, 1 = Monday, ... 6 = Saturday.
		expect(meetsOn('MWF', 1)).toBe(true);
		expect(meetsOn('MWF', 3)).toBe(true);
		expect(meetsOn('MWF', 5)).toBe(true);
		expect(meetsOn('MWF', 2)).toBe(false);
		// T is Tuesday and H is Thursday, never the other way around.
		expect(meetsOn('TH', 2)).toBe(true);
		expect(meetsOn('TH', 4)).toBe(true);
		expect(meetsOn('TH', 1)).toBe(false);
		// S is Saturday and U is Sunday.
		expect(meetsOn('S', 6)).toBe(true);
		expect(meetsOn('U', 0)).toBe(true);
		expect(meetsOn('U', 6)).toBe(false);
		// Individual days, empty and junk values match nothing.
		expect(meetsOn('W', 3)).toBe(true);
		expect(meetsOn('W', 2)).toBe(false);
		expect(meetsOn('', 1)).toBe(false);
		expect(meetsOn(null, 1)).toBe(false);
		expect(meetsOn('MX', 1)).toBe(true);
		expect(meetsOn('MX', 3)).toBe(false);
		// Out-of-range weekdays match nothing rather than throwing.
		expect(meetsOn('MWF', 7)).toBe(false);
		expect(meetsOn('MWF', -1)).toBe(false);
	});
	it('formatWallClock', () => {
		expect(formatWallClock('09:00:00')).toBe('9:00 AM');
		expect(formatWallClock('13:30:00')).toBe('1:30 PM');
		expect(formatWallClock('bad')).toBe('bad');
	});
	it('parseDateOnly', () => {
		expect(parseDateOnly('2026-10-21')).not.toBeNull();
		expect(parseDateOnly('bad')).toBeNull();
	});
	it('formatInZone', () => {
		expect(formatInZone(null, 'UTC', {})).toBe('');
		expect(formatInZone('bad', 'UTC', {})).toBe('');
		expect(typeof formatInZone('2026-10-21T10:30:00Z', 'UTC', { hour: '2-digit', minute: '2-digit' })).toBe('string');
	});
	it('zonedClock resolves the institution weekday and minute-of-day', () => {
		// 23:30 UTC on Monday is 07:30 on Tuesday in Manila.
		expect(zonedClock('2026-12-14T23:30:00Z', 'Asia/Manila')).toEqual({
			weekday: 2,
			minutes: 7 * 60 + 30,
			second: 0
		});
		// UTC keeps the same instant on Monday.
		expect(zonedClock('2026-12-14T23:30:00Z', 'UTC')).toEqual({
			weekday: 1,
			minutes: 23 * 60 + 30,
			second: 0
		});
		expect(zonedClock(null, 'UTC')).toBeNull();
		expect(zonedClock('bad', 'UTC')).toBeNull();
	});
	it('anchorClock/clockAt advance by monotonic elapsed time', () => {
		const anchor = anchorClock('2026-12-14T09:00:00Z', 1000);
		expect(anchor).not.toBeNull();
		expect(clockAt(anchor!, 0)).toBe('2026-12-14T09:00:00.000Z');
		expect(clockAt(anchor!, 90_000)).toBe('2026-12-14T09:01:30.000Z');
		// The API serialises aware instants with an offset, not always `Z`.
		const manila = anchorClock('2026-12-14T17:00:00+08:00', 0);
		expect(manila?.epochMs).toBe(Date.parse('2026-12-14T09:00:00Z'));
		expect(anchorClock(null, 0)).toBeNull();
		expect(anchorClock('bad', 0)).toBeNull();
	});
	it('meetingStatusAt mirrors the backend start/end boundaries', () => {
		expect(meetingStatusAt('09:00:00', '10:00:00', 8 * 60 + 59)).toBe('upcoming');
		expect(meetingStatusAt('09:00:00', '10:00:00', 9 * 60)).toBe('in_progress');
		expect(meetingStatusAt('09:00:00', '10:00:00', 9 * 60 + 59)).toBe('in_progress');
		expect(meetingStatusAt('09:00:00', '10:00:00', 10 * 60)).toBe('completed');
		expect(meetingStatusAt('bad', '10:00:00', 9 * 60)).toBeNull();
	});
});