// shared/utils/schedule.ts
// Pure schedule math shared by the offering create surfaces (the Setup
// Wizard step 3 and the Offerings page modal). No Svelte, no I/O — every
// function is a pure computation over plain data, so the rules below can
// be verified by execution (see the wizard/modal submit paths that call
// them) without rendering anything.
//
// Counting rule (also documented in api-contracts.md): one session per
// meeting day. A Monday lecture plus a Wednesday lab counts 2 sessions/week,
// and one MWF row counts 3. Weekly hours are Σ duration × day count.
//
// The two display helpers at the bottom turn the same wire values into
// readable text (day names, a 12-hour clock) for surfaces that show a
// schedule rather than edit one.

import { DAY_OPTIONS } from '$lib/shared/constants/days';

export interface ScheduleMeetingLike {
	schedule_days: string;
	schedule_start_time: string;
	schedule_end_time: string;
}

const DAY_LETTERS = /[A-Z]/g;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(:([0-5]\d))?$/;

export const parseTimeToMinutes = (value: string): number | null => {
	const match = TIME_RE.exec(value.trim());
	if (!match) return null;
	return Number(match[1]) * 60 + Number(match[2]);
};

// Distinct day letters in a compact days string ("MWF" -> 3). Upper-cased
// and de-duplicated so legacy free text cannot inflate the count.
export const distinctDayCount = (days: string): number =>
	new Set(days.toUpperCase().match(DAY_LETTERS) ?? []).size;

export const meetingDurationMinutes = (start: string, end: string): number | null => {
	const from = parseTimeToMinutes(start);
	const to = parseTimeToMinutes(end);
	if (from === null || to === null || to <= from) return null;
	return to - from;
};

// Total scheduled hours per week across meetings. Rows with invalid or
// end-before-start times contribute nothing (validation reports those
// separately); the result is rounded to two decimals.
export const weeklyMeetingHours = (rows: ScheduleMeetingLike[]): number => {
	let total = 0;
	for (const row of rows) {
		const minutes = meetingDurationMinutes(row.schedule_start_time, row.schedule_end_time);
		if (minutes === null) continue;
		total += (minutes / 60) * distinctDayCount(row.schedule_days);
	}
	return Math.round(total * 100) / 100;
};

export interface WeeklyHoursBreakdown {
	/** Σ meeting durations in hours/week, rounded to two decimals. */
	scheduled: number;
	/** Course units requirement in hours/week (1 unit = 1 hour). */
	limit: number;
	/** limit − scheduled, rounded to two decimals (negative when over). */
	remaining: number;
	/** True when scheduled exceeds the requirement. */
	over: boolean;
	/** True when scheduled falls short of the requirement. */
	under: boolean;
	/** Minute-rounded verdict: 'ok' when the total matches the requirement. */
	status: 'ok' | 'over' | 'under';
}

// Weekly total against the course units requirement (D79): units are the
// required scheduled meeting hours per week. Pure, so both offering create
// surfaces and the offering detail page share it with the backend rule
// (`_check_weekly_hours` in course/service.py). Comparison is in whole
// minutes — meeting durations are minute-precise times an integer day count,
// so rounding here only absorbs float dust, never a real deviation.
export const weeklyHoursBreakdown = (
	rows: ScheduleMeetingLike[],
	units: number | null | undefined
): WeeklyHoursBreakdown | null => {
	if (units === null || units === undefined || !Number.isFinite(units)) return null;
	const scheduled = weeklyMeetingHours(rows);
	const limit = Math.round(units * 100) / 100;
	const remaining = Math.round((limit - scheduled) * 100) / 100;
	const status =
		Math.round(scheduled * 60) === Math.round(limit * 60)
			? ('ok' as const)
			: scheduled > limit
				? ('over' as const)
				: ('under' as const);
	return { scheduled, limit, remaining, over: status === 'over', under: status === 'under', status };
};

// Whether a schedule write must be blocked (D79). `oldScheduled` is the
// current active-set total, or null when there is none (offering creation:
// the payload is the whole schedule, so it must match exactly).
// Grandfathered or mid-build totals off the requirement may only converge:
// strictly closer without crossing to the other side. Mirrors
// `_check_weekly_hours` — keep the two in sync.
export const weeklyWriteBlocked = (
	oldScheduled: number | null | undefined,
	newScheduled: number,
	limit: number
): boolean => {
	const limMin = Math.round(limit * 60);
	const newMin = Math.round(newScheduled * 60);
	if (newMin === limMin) return false;
	if (oldScheduled === null || oldScheduled === undefined || !Number.isFinite(oldScheduled))
		return true;
	const oldMin = Math.round(oldScheduled * 60);
	if (oldMin === limMin) return true;
	const sameSide = (newMin - limMin) * (oldMin - limMin) > 0;
	return !(sameSide && Math.abs(newMin - limMin) < Math.abs(oldMin - limMin));
};

// Weekly session count: one session per meeting day, so a multi-day row
// counts each of its days (MWF is 3 sessions). The Setup Wizard rows are
// single-day, so there it reduces to the row count; the offering detail
// reuses this for multi-day rows. It only ever sums integer day counts.
export const weeklySessionCount = (rows: ScheduleMeetingLike[]): number =>
	rows.reduce((total, row) => total + distinctDayCount(row.schedule_days), 0);

// Total expected sessions for the term — the same product the risk batch
// uses (semester_weeks × sessions_per_week). Null until both inputs hold
// positive integers, so the UI shows a placeholder instead of NaN.
export const totalExpectedSessions = (
	sessionsPerWeek: string,
	semesterWeeks: string
): number | null => {
	const perWeek = Number(sessionsPerWeek);
	const weeks = Number(semesterWeeks);
	if (!Number.isInteger(perWeek) || perWeek <= 0) return null;
	if (!Number.isInteger(weeks) || weeks <= 0) return null;
	return perWeek * weeks;
};

export interface MeetingOverlap {
	a: number;
	b: number;
	days: string;
}

// Same-day time intersections between meeting rows (any types). The backend
// permits overlaps — there is no overlap guard server-side — so this is UI
// guidance only and must never block a submit.
export const findOverlappingMeetings = (rows: ScheduleMeetingLike[]): MeetingOverlap[] => {
	const parsed = rows.map((row) => ({
		days: new Set(row.schedule_days.toUpperCase().match(DAY_LETTERS) ?? []),
		from: parseTimeToMinutes(row.schedule_start_time),
		to: parseTimeToMinutes(row.schedule_end_time),
	}));
	const overlaps: MeetingOverlap[] = [];
	for (let i = 0; i < parsed.length; i += 1) {
		const left = parsed[i];
		if (left.days.size === 0 || left.from === null || left.to === null || left.to <= left.from)
			continue;
		for (let j = i + 1; j < rows.length; j += 1) {
			const right = parsed[j];
			if (
				right.days.size === 0 ||
				right.from === null ||
				right.to === null ||
				right.to <= right.from
			)
				continue;
			const shared = [...left.days].filter((day) => right.days.has(day)).sort();
			if (shared.length > 0 && left.from < right.to && right.from < left.to) {
				overlaps.push({ a: i, b: j, days: shared.join('') });
			}
		}
	}
	return overlaps;
}

export interface MeetingDuplicate {
	index: number;
	first: number;
}

// Exact-duplicate rows per the backend unique key (session_type,
// schedule_days, schedule_start_time). Rows with blank days/start cannot
// be judged — callers must only pass schema-valid rows.
export const findDuplicateMeetings = (
	rows: { session_type: string; schedule_days: string; schedule_start_time: string }[]
): MeetingDuplicate[] => {
	const seen = new Map<string, number>();
	const duplicates: MeetingDuplicate[] = [];
	rows.forEach((row, index) => {
		const days = row.schedule_days.trim().toUpperCase();
		const start = row.schedule_start_time.trim();
		if (!days || !start) return;
		const key = [row.session_type, days, start].join('|');
		const first = seen.get(key);
		if (first === undefined) {
			seen.set(key, index);
		} else {
			duplicates.push({ index, first });
		}
	});
	return duplicates;
};

// --- Display helpers --------------------------------------------------------

// Day letters -> day names, in the canonical week order, using the one
// shared list in `shared/constants/days.ts`. Those are the same single-letter
// codes the backend reads (`shared/schedule.py::DAY_WEEKDAYS`, where T is
// Tuesday and H is Thursday because T was taken), so the names here match
// what the server stored without a second mapping.
//
// Unknown letters are ignored, and the result follows the calendar rather
// than the raw string, so "FMW" reads Monday, Wednesday, Friday.
export const dayLabels = (days: string): string[] => {
	const wanted = new Set(days.toUpperCase().match(DAY_LETTERS) ?? []);
	return DAY_OPTIONS.filter((day) => wanted.has(day.code)).map((day) => day.label);
};

// Whether a `schedule_days` string includes the day `jsWeekday` names, where
// `jsWeekday` is JavaScript's `Date#getDay()` (0 = Sunday). Mirrors the backend
// rule `student/service.py::_meets_on` / `shared/schedule.py::DAY_WEEKDAYS`:
// `T` is Tuesday and `H` is Thursday, `S` is Saturday and `U` is Sunday.
// Unknown letters and out-of-range weekdays match nothing.
const JS_DAY_LETTERS: Record<number, string> = {
	0: 'U',
	1: 'M',
	2: 'T',
	3: 'W',
	4: 'H',
	5: 'F',
	6: 'S'
};

export const meetsOn = (days: string | null | undefined, jsWeekday: number): boolean => {
	const letter = JS_DAY_LETTERS[jsWeekday];
	if (letter === undefined) return false;
	return (days ?? '').trim().toUpperCase().includes(letter);
};

// Where one meeting's wall-clock interval sits relative to the institution's
// current minute-of-day. Mirrors `_schedule_status` in
// `features/dashboard/service.py`: the start minute is in progress and the end
// minute is completed. Null for an unparsable interval so callers can fall back
// to the server's label instead of inventing one.
export type MeetingStatus = 'upcoming' | 'in_progress' | 'completed';

export const meetingStatusAt = (
	start: string,
	end: string,
	minutesOfDay: number
): MeetingStatus | null => {
	const from = parseTimeToMinutes(start);
	const to = parseTimeToMinutes(end);
	if (from === null || to === null) return null;
	if (minutesOfDay < from) return 'upcoming';
	if (minutesOfDay >= to) return 'completed';
	return 'in_progress';
};

// One reading of a wire timestamp. The API sends an offset for aware instants;
// a value without one is read as UTC rather than the device's local zone, so a
// shifted device cannot move the instant. Null means "not a timestamp".
const asInstant = (iso: string | null): Date | null => {
	if (iso === null) return null;
	const normalizedIso = /[zZ]|[+-]\d{2}:?\d{2}$/u.test(iso) ? iso : `${iso}Z`;
	const instant = new Date(normalizedIso);
	return Number.isNaN(instant.getTime()) ? null : instant;
};

// How often open pages re-read the anchored institution clock. Statuses are
// minute-precision, so 30 s is frequent enough to flip at the boundary without
// a per-second render.
export const CLOCK_TICK_MS = 30_000;

// An instant anchored to the server's `current_time`, advanced by the browser's
// monotonic clock rather than its wall clock. A device whose date/time is wrong
// still counts elapsed time correctly, so it cannot move a class between
// upcoming/in progress/completed or miss midnight in the institution's zone.
export interface ClockAnchor {
	/** Epoch milliseconds of the server's `current_time`. */
	epochMs: number;
	/** `performance.now()` captured when the server clock was anchored. */
	monotonicMs: number;
}

export const anchorClock = (
	iso: string | null,
	monotonicMs: number
): ClockAnchor | null => {
	const instant = asInstant(iso);
	if (instant === null) return null;
	return { epochMs: instant.getTime(), monotonicMs };
};

// The anchored instant after `elapsedMs` of monotonic time, as an ISO string.
export const clockAt = (anchor: ClockAnchor, elapsedMs: number): string =>
	new Date(anchor.epochMs + elapsedMs).toISOString();

export interface ZonedClock {
	/** JavaScript weekday index in the zone (0 = Sunday). */
	weekday: number;
	/** Minutes since midnight in the zone. */
	minutes: number;
	/** Second within the minute in the zone. */
	second: number;
}

// The weekday and minute-of-day an instant reads in a named zone. This is what
// a page comparing `schedule_days`/`schedule_start_time` needs, and it never
// consults the browser's own clock or timezone. Null when the instant cannot be
// read; an unknown zone falls back to UTC, matching `formatInZone`.
export const zonedClock = (
	iso: string | null,
	timeZone: string
): ZonedClock | null => {
	const parts = zonedParts(iso, timeZone, {
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23'
	});
	if (parts === null) return null;
	const { year, month, day, hour, minute, second } = parts;
	if (!year || !month || !day || !hour || !minute || !second) return null;

	const weekday = new Date(
		Date.UTC(Number(year), Number(month) - 1, Number(day))
	).getUTCDay();

	return {
		weekday,
		minutes: Number(hour) * 60 + Number(minute),
		second: Number(second)
	};
};

// Institution wall clock ("09:00:00") -> a readable 12-hour clock ("9:00 AM").
// Class times are naive wall clock in `INSTITUTION_TIMEZONE`, not instants,
// so they are formatted and never converted. An unparsable value is returned
// unchanged rather than replaced by a guess.
export const formatWallClock = (value: string): string => {
	const match = TIME_RE.exec(value.trim());
	if (!match) return value.trim();
	const hour = Number(match[1]);
	const suffix = hour >= 12 ? 'PM' : 'AM';
	const hour12 = hour % 12 === 0 ? 12 : hour % 12;
	return `${hour12}:${match[2]} ${suffix}`;
};

// A calendar date ("2026-10-21") as a local Date. The string is a day, not an
// instant: `new Date("2026-10-21")` is midnight UTC and would read as the
// previous day west of Greenwich, so the parts are read and built locally.
export const parseDateOnly = (value: string): Date | null => {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
	if (!match) return null;
	const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	return Number.isNaN(date.getTime()) ? null : date;
};

// An instant rendered in a named zone. The browser's own zone is not the
// institution's (D94), so the zone comes from the server and the instant is
// formatted in it — never converted by hand. An unknown zone falls back to
// UTC, and an unparsable instant reads as an empty string.
export const formatInZone = (
	iso: string | null,
	timeZone: string,
	options: Intl.DateTimeFormatOptions
): string => {
	const instant = asInstant(iso);
	if (instant === null) return '';
	const zone = timeZone && timeZone.trim() !== '' ? timeZone : 'UTC';

	try {
		return new Intl.DateTimeFormat(undefined, { ...options, timeZone: zone }).format(instant);
	} catch {
		return new Intl.DateTimeFormat(undefined, { ...options, timeZone: 'UTC' }).format(instant);
	}
};

// The parts of an instant in a named zone, or null when it cannot be read.
// The parts are what a date or time input needs: the browser formats a
// locale string, but an input wants "2026-10-21" and "08:30" whatever the
// user's locale is.
const zonedParts = (
	iso: string | null,
	timeZone: string,
	options: Intl.DateTimeFormatOptions
): Record<string, string> | null => {
	const instant = asInstant(iso);
	if (instant === null) return null;
	const zone = timeZone && timeZone.trim() !== '' ? timeZone : 'UTC';

	let formatted: Intl.DateTimeFormatPart[];
	try {
		formatted = new Intl.DateTimeFormat('en-CA', { ...options, timeZone: zone }).formatToParts(
			instant
		);
	} catch {
		formatted = new Intl.DateTimeFormat('en-CA', { ...options, timeZone: 'UTC' }).formatToParts(
			instant
		);
	}

	const parts: Record<string, string> = {};
	for (const part of formatted) {
		if (part.type !== 'literal') parts[part.type] = part.value;
	}

	return parts;
};

// An instant as the "YYYY-MM-DD" a date input takes, in a named zone.
export const zonedDateInputValue = (iso: string | null, timeZone: string): string => {
	const parts = zonedParts(iso, timeZone, {
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	});
	if (parts === null) return '';
	const { year, month, day } = parts;
	if (!year || !month || !day) return '';
	return `${year}-${month}-${day}`;
};

// An instant as the "HH:MM" a time input takes, in a named zone. The hour
// cycle is h23, so midnight reads "00:30" and not "24:30".
export const zonedTimeInputValue = (iso: string | null, timeZone: string): string => {
	const parts = zonedParts(iso, timeZone, {
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23'
	});
	if (parts === null) return '';
	const { hour, minute } = parts;
	if (!hour || !minute) return '';
	return `${hour}:${minute}`;
};
