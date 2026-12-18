import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	QueueCryptoError,
	decryptQueuedPayload,
	encryptQueuedPayload,
	isQueuedPayloadEnvelope,
	looksLikeEncryptedPayload
} from './queueCrypto';

const locator = { id: 'queue-row-1', type: 'attendance_scan' };

const payload = {
	sessionId: 42,
	sessionCode: 'S-42',
	studentNumber: '2024-0001',
	gps: { lat: 14.5995, lng: 120.9842, accuracy: 12 },
	livenessEvidence: {
		blinkDetected: true,
		headTurnLeft: true,
		headTurnRight: true,
		earSamples: [0.3],
		pnpEvidence: {},
		faceImage: 'FACE_FRAME_MARKER'
	},
	liveFaceImage: 'LIVE_FACE_IMAGE_MARKER',
	scannedAt: '2026-02-01T08:05:00.000Z',
	idempotencyKey: 'idempotency-marker'
};

const flipBase64Char = (value: string): string => {
	const flipped = value[0] === 'A' ? 'B' : 'A';
	return `${flipped}${value.slice(1)}`;
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('queueCrypto', () => {
	it('round-trips the full queued payload', async () => {
		const envelope = await encryptQueuedPayload(locator, payload);

		expect(isQueuedPayloadEnvelope(envelope)).toBe(true);
		expect(Object.keys(envelope).sort()).toEqual(['ciphertext', 'iv', 'v']);
		expect(envelope.v).toBe(1);

		const decrypted = await decryptQueuedPayload<typeof payload>(locator, envelope);
		expect(decrypted).toEqual(payload);
	});

	it('uses a fresh IV and ciphertext for every encryption', async () => {
		const first = await encryptQueuedPayload(locator, payload);
		const second = await encryptQueuedPayload(locator, payload);

		expect(first.iv).not.toBe(second.iv);
		expect(first.ciphertext).not.toBe(second.ciphertext);
		await expect(decryptQueuedPayload(locator, first)).resolves.toEqual(payload);
		await expect(decryptQueuedPayload(locator, second)).resolves.toEqual(payload);
	});

	it('rejects ciphertext transplanted to another row or type', async () => {
		const envelope = await encryptQueuedPayload(locator, payload);

		await expect(
			decryptQueuedPayload({ id: 'other-row', type: locator.type }, envelope)
		).rejects.toMatchObject({
			name: 'QueueCryptoError',
			code: 'queue_decryption_failed'
		});
		await expect(
			decryptQueuedPayload({ id: locator.id, type: 'other_type' }, envelope)
		).rejects.toMatchObject({
			name: 'QueueCryptoError',
			code: 'queue_decryption_failed'
		});
	});

	it('rejects tampered ciphertext and IVs', async () => {
		const envelope = await encryptQueuedPayload(locator, payload);

		await expect(
			decryptQueuedPayload(locator, {
				...envelope,
				ciphertext: flipBase64Char(envelope.ciphertext)
			})
		).rejects.toMatchObject({ code: 'queue_decryption_failed' });

		await expect(
			decryptQueuedPayload(locator, { ...envelope, iv: 'not-valid-base64!!' })
		).rejects.toMatchObject({ code: 'queue_decryption_failed' });

		await expect(
			decryptQueuedPayload(locator, { ...envelope, iv: 'AAAA' })
		).rejects.toMatchObject({ code: 'queue_decryption_failed' });

		await expect(
			decryptQueuedPayload(locator, { ...envelope, ciphertext: 'AAAA' })
		).rejects.toMatchObject({ code: 'queue_decryption_failed' });
	});

	it('distinguishes encrypted envelopes from legacy plaintext payloads', () => {
		expect(isQueuedPayloadEnvelope(payload)).toBe(false);
		expect(isQueuedPayloadEnvelope({ v: 2, iv: 'a', ciphertext: 'b' })).toBe(false);
		expect(looksLikeEncryptedPayload(payload)).toBe(false);
		expect(looksLikeEncryptedPayload({ v: 2, iv: 'a', ciphertext: 'b' })).toBe(true);
		expect(looksLikeEncryptedPayload({ iv: 'a' })).toBe(true);
		expect(looksLikeEncryptedPayload({ ciphertext: 'b' })).toBe(true);
		expect(looksLikeEncryptedPayload(null)).toBe(false);
	});

	it('maps unavailable WebCrypto to queue_crypto_unavailable', async () => {
		vi.resetModules();
		vi.stubGlobal('crypto', undefined);

		const fresh = await import('./queueCrypto');
		await expect(fresh.encryptQueuedPayload(locator, payload)).rejects.toBeInstanceOf(
			fresh.QueueCryptoError
		);
		await expect(fresh.encryptQueuedPayload(locator, payload)).rejects.toMatchObject({
			code: 'queue_crypto_unavailable'
		});
	});

	it('constructs typed QueueCryptoError instances', () => {
		const error = new QueueCryptoError('queue_encryption_failed', 'failed');
		expect(error.name).toBe('QueueCryptoError');
		expect(error.code).toBe('queue_encryption_failed');
	});
});
