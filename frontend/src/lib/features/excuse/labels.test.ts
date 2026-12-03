import { describe, expect, it } from 'vitest';
import { originalLabel, truncated, typeLabel } from './labels';
import type { ExcuseRequest } from '$lib/shared/types/excuse';

const row = (initiatedVia: ExcuseRequest['initiatedVia']): ExcuseRequest => ({
	id: 1,
	studentId: 10,
	studentNumber: 'S1',
	studentName: 'Student One',
	section: 'A',
	courseCode: 'CS101',
	courseName: 'Intro',
	sessionId: 20,
	sessionCode: 'ABC123',
	sessionDate: '2026-01-01',
	initiatedVia,
	reason: 'Reason',
	status: 'pending',
	originalStatus: 'absent',
	requestedAt: '2026-01-01T00:00:00Z',
	attachmentNames: []
});

describe('excuse labels', () => {
	it('labels each initiated-via type', () => {
		expect(typeLabel(row('quick'))).toBe('Quick');
		expect(typeLabel(row('prof_with_evidence'))).toBe('With evidence');
		expect(typeLabel(row('request'))).toBe('Student request');
	});

	it('renders unknown original status as an em dash', () => {
		expect(originalLabel('unknown')).toBe('—');
		expect(originalLabel('absent')).toBe('absent');
		expect(originalLabel('late')).toBe('late');
		expect(originalLabel('rejected')).toBe('rejected');
	});

	it('truncates only when over the limit', () => {
		expect(truncated('short')).toBe('short');
		expect(truncated('x'.repeat(64))).toBe('x'.repeat(64));
		expect(truncated('x'.repeat(65))).toBe(`${'x'.repeat(63)}…`);
		expect(truncated('abcdef', 4)).toBe('abc…');
	});
});
