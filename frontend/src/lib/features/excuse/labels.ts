// features/excuse/labels.ts
// Display labels shared by the professor excuse queue and its modals. Pure
// functions so the table and the detail dialog can never disagree on copy.

import type { ExcuseOriginalStatus, ExcuseRequest } from '$lib/shared/types/excuse';

export const typeLabel = (row: ExcuseRequest): string =>
	row.initiatedVia === 'quick'
		? 'Quick'
		: row.initiatedVia === 'prof_with_evidence'
			? 'With evidence'
			: 'Student request';

// Live rows carry no pre-excuse status (no professor-visible source), so
// they read `unknown` — render an em dash rather than a guessed value.
export const originalLabel = (value: ExcuseOriginalStatus): string =>
	value === 'unknown' ? '—' : value;

export const truncated = (value: string, max = 64): string =>
	value.length > max ? `${value.slice(0, max - 1)}…` : value;
