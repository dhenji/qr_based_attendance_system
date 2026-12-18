import { describe, it, expect } from 'vitest';
import { APIError } from '$lib/api/client';
import { toScanMessage, SCAN_ERROR_MESSAGES } from './errors';

describe('toScanMessage', () => {
	const fallback = 'fallback message';

	it('returns mapped message for known code', () => {
		const err = new APIError('duplicate_scan', 'dup');
		expect(toScanMessage(err, fallback)).toBe(SCAN_ERROR_MESSAGES.duplicate_scan);
	});

	it('keeps the enrollment safe when decryption is unavailable', () => {
		const err = new APIError('face_embedding_unavailable', 'unavailable', undefined, 503);
		const message = toScanMessage(err, fallback);

		expect(message).toBe(SCAN_ERROR_MESSAGES.face_embedding_unavailable);
		expect(message.toLowerCase()).not.toContain('re-enroll');
		expect(message.toLowerCase()).not.toContain('overwrite');
	});

	it('maps queue crypto failure codes to clear guidance', () => {
		for (const code of [
			'queue_decryption_failed',
			'queue_encryption_failed',
			'queue_crypto_unavailable'
		]) {
			const message = toScanMessage(new APIError(code, 'failed'), fallback);
			expect(message).toBe(SCAN_ERROR_MESSAGES[code]);
			expect(message.toLowerCase()).not.toContain('re-enroll');
		}
	});

	it('maps coded non-API errors such as QueueCryptoError without leaking raw text', () => {
		for (const code of [
			'queue_decryption_failed',
			'queue_encryption_failed',
			'queue_crypto_unavailable'
		]) {
			const err = Object.assign(new Error('technical crypto diagnostic'), { code });
			expect(toScanMessage(err, fallback)).toBe(SCAN_ERROR_MESSAGES[code]);
		}
	});

	it('ignores prototype member names as error codes', () => {
		const apiErr = new APIError('toString', 'api failure');
		expect(toScanMessage(apiErr, fallback)).toBe(fallback);
		const clientErr = Object.assign(new Error('client failure'), { code: 'toString' });
		expect(toScanMessage(clientErr, fallback)).toBe('client failure');
	});

	it('appends remaining attempts when provided', () => {
		const err = new APIError('face_mismatch', 'nope');
		expect(toScanMessage(err, fallback, 2)).toBe(
			`${SCAN_ERROR_MESSAGES.face_mismatch} (2 attempts remaining)`
		);
	});

	it('does not append remaining attempts when null', () => {
		const err = new APIError('face_mismatch', 'nope');
		expect(toScanMessage(err, fallback, null)).toBe(SCAN_ERROR_MESSAGES.face_mismatch);
	});

	it('appends 0 attempts remaining for exhaustion', () => {
		const err = new APIError('attendance_attempt_limit_reached', 'limit reached');
		expect(toScanMessage(err, fallback, 0)).toBe(
			`${SCAN_ERROR_MESSAGES.attendance_attempt_limit_reached} (0 attempts remaining)`
		);
	});

	it('defaults exhaustion to 0 attempts remaining when remaining is omitted', () => {
		const err = new APIError('attendance_attempt_limit_reached', 'limit reached');
		expect(toScanMessage(err, fallback)).toBe(
			`${SCAN_ERROR_MESSAGES.attendance_attempt_limit_reached} (0 attempts remaining)`
		);
	});

	it('returns a single normalized remaining-attempt suffix for exhaustion errors', () => {
		const err = new APIError(
			'attendance_attempt_limit_reached',
			'Maximum of 3 attendance attempts reached for this session (0 attempts remaining)'
		);
		expect(toScanMessage(err, fallback, 0)).toBe(
			`${SCAN_ERROR_MESSAGES.attendance_attempt_limit_reached} (0 attempts remaining)`
		);
	});

	it('returns closed copy for 410 status with unknown code', () => {
		const err = new APIError('some_unknown_code', 'gone', undefined, 410);
		expect(toScanMessage(err, fallback)).toBe('This session has closed for scanning.');
	});

	it('returns fallback for unknown code without 410', () => {
		const err = new APIError('totally_unknown', 'msg');
		expect(toScanMessage(err, fallback)).toBe(fallback);
	});

	it('returns error message for Error instance', () => {
		expect(toScanMessage(new Error('boom'), fallback)).toBe('boom');
	});

	it('returns fallback for empty Error message', () => {
		expect(toScanMessage(new Error(''), fallback)).toBe(fallback);
	});

	it('returns fallback for non-Error unknown', () => {
		expect(toScanMessage(42, fallback)).toBe(fallback);
		expect(toScanMessage(null, fallback)).toBe(fallback);
	});
});