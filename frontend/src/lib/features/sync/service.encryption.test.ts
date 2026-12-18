import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isMockMode } from '$lib/api/client';
import { submitAttendanceScan } from '$lib/features/liveness/service';
import type { LivenessEvidence } from '$lib/shared/types';
import { flushQueue, queue, type QueuedScan, type QueuedScanPayload } from './service';

const db = vi.hoisted(() => {
	const stores = new Map<string, Map<IDBValidKey, unknown>>();
	const store = (name: string): Map<IDBValidKey, unknown> => {
		let map = stores.get(name);
		if (!map) {
			map = new Map();
			stores.set(name, map);
		}
		return map;
	};
	const keyFor = (storeName: string, value: unknown): IDBValidKey => {
		const record = value as Record<string, unknown>;
		if (storeName === 'session_cache') return record.session_id as IDBValidKey;
		if (storeName === 'face_embeddings') return record.student as IDBValidKey;
		return record.id as IDBValidKey;
	};
	const constraintError = (): Error => {
		const error = new Error('Key already exists');
		error.name = 'ConstraintError';
		return error;
	};
	return {
		stores,
		store,
		keyFor,
		constraintError,
		idbGet: vi.fn(async (storeName: string, key: IDBValidKey) => store(storeName).get(key)),
		idbGetAll: vi.fn(async (storeName: string) => [...store(storeName).values()]),
		idbPut: vi.fn(async (storeName: string, value: unknown) => {
			store(storeName).set(keyFor(storeName, value), value);
		}),
		idbAdd: vi.fn(async (storeName: string, value: unknown) => {
			const key = keyFor(storeName, value);
			if (store(storeName).has(key)) throw constraintError();
			store(storeName).set(key, value);
		}),
		idbDelete: vi.fn(async (storeName: string, key: IDBValidKey) => {
			store(storeName).delete(key);
		})
	};
});

vi.mock('./db', () => ({
	DB_NAME: 'attendly',
	DB_VERSION: 2,
	QUEUE_STORE: 'attendance_queue',
	SESSION_STORE: 'session_cache',
	FACE_STORE: 'face_embeddings',
	KEY_STORE: 'face_keys',
	openAppDb: vi.fn(),
	idbGet: db.idbGet,
	idbGetAll: db.idbGetAll,
	idbPut: db.idbPut,
	idbAdd: db.idbAdd,
	idbDelete: db.idbDelete
}));

vi.mock('$lib/api/client', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/api/client')>();
	return {
		...actual,
		isMockMode: vi.fn()
	};
});

vi.mock('$lib/features/liveness/service', () => ({
	submitAttendanceScan: vi.fn()
}));

const mockedIsMockMode = vi.mocked(isMockMode);
const mockedSubmit = vi.mocked(submitAttendanceScan);

const scanResult = () => ({
	id: 1,
	status: 'present' as const,
	scannedAt: '2026-02-01T08:05:00Z',
	expiresAt: '2026-02-01T09:00:00Z'
});

const evidence: LivenessEvidence = {
	blinkDetected: true,
	headTurnLeft: true,
	headTurnRight: true,
	earSamples: [0.3],
	pnpEvidence: { marker: 'PNP_MARKER' },
	faceImage: 'LIVENESS_FACE_IMAGE_MARKER'
};

type StoredQueueRow = {
	id: string;
	type: 'attendance_scan';
	status: string;
	payload: Record<string, unknown>;
	createdAt: string;
	updatedAt: string;
	attempts: number;
	maxAttempts: number;
	lastError: string | null;
};

let sessionSeq = 5000;
const nextSessionId = (): number => {
	sessionSeq += 1;
	return sessionSeq;
};

const makePayload = (
	sessionId: number,
	overrides: Partial<QueuedScanPayload> = {}
): QueuedScanPayload => ({
	sessionId,
	sessionCode: `SESSION-CODE-${sessionId}`,
	studentNumber: '2024-0001',
	gps: { lat: 14.5995, lng: 120.9842, accuracy: 12 },
	livenessEvidence: evidence,
	liveFaceEmbedding: 'LIVE_FACE_EMBEDDING_MARKER',
	liveFaceImage: 'LIVE_FACE_IMAGE_MARKER',
	scannedAt: '2026-02-01T08:05:00.000Z',
	idempotencyKey: `IDEMPOTENCY-${sessionId}`,
	...overrides
});

const makeRecord = (payload: QueuedScanPayload) => ({
	type: 'attendance_scan' as const,
	payload
});

const queueRows = (): StoredQueueRow[] =>
	[...db.store('attendance_queue').values()] as StoredQueueRow[];

const rawRow = (id: string): StoredQueueRow | undefined =>
	db.store('attendance_queue').get(id) as StoredQueueRow | undefined;

const seedRawRow = (row: StoredQueueRow): void => {
	db.store('attendance_queue').set(row.id, row);
};

const flipBase64Char = (value: string): string => {
	const flipped = value[0] === 'A' ? 'B' : 'A';
	return `${flipped}${value.slice(1)}`;
};

const SECRET_MARKERS = [
	'2024-0001',
	'LIVE_FACE_IMAGE_MARKER',
	'LIVE_FACE_EMBEDDING_MARKER',
	'LIVENESS_FACE_IMAGE_MARKER',
	'PNP_MARKER',
	'2026-02-01T08:05:00.000Z',
	'14.5995',
	'120.9842',
	'blinkDetected',
	'earSamples',
	'livenessEvidence'
];

beforeEach(() => {
	vi.clearAllMocks();
	for (const map of db.stores.values()) map.clear();
	mockedIsMockMode.mockReturnValue(false);
	mockedSubmit.mockResolvedValue(scanResult());
	vi.stubGlobal('indexedDB', {});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('encrypted offline queue storage', () => {
	it('persists only a versioned ciphertext envelope and minimal metadata', async () => {
		const sessionId = nextSessionId();
		const payload = makePayload(sessionId);

		const row = await queue.enqueue(makeRecord(payload));

		expect(row.payload).toEqual(payload);
		expect(queueRows()).toHaveLength(1);
		const raw = rawRow(row.id)!;
		expect(raw).toMatchObject({
			id: row.id,
			type: 'attendance_scan',
			status: 'pending',
			attempts: 0,
			maxAttempts: 25,
			lastError: null,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt
		});
		expect(raw.payload).toMatchObject({
			v: 1,
			iv: expect.any(String),
			ciphertext: expect.any(String)
		});
		expect(Object.keys(raw.payload).sort()).toEqual(['ciphertext', 'iv', 'v']);

		const serialized = JSON.stringify(raw);
		for (const marker of [
			...SECRET_MARKERS,
			payload.sessionCode,
			payload.idempotencyKey as string
		]) {
			expect(serialized).not.toContain(marker);
		}
	});

	it('preserves the encrypted envelope across metadata updates and orphan recovery', async () => {
		const row = await queue.enqueue(makeRecord(makePayload(nextSessionId())));
		const envelope = rawRow(row.id)!.payload;

		await queue.updateStatus(row.id, 'syncing');
		expect(rawRow(row.id)!.status).toBe('syncing');
		expect(rawRow(row.id)!.payload).toEqual(envelope);

		const pending = await queue.getPending();
		expect(pending).toHaveLength(1);
		expect(pending[0].status).toBe('pending');
		expect(rawRow(row.id)!.payload).toEqual(envelope);
		expect(JSON.stringify(rawRow(row.id))).not.toContain('LIVE_FACE_IMAGE_MARKER');
		expect(JSON.stringify(rawRow(row.id))).not.toContain('2024-0001');
	});

	it('keeps metadata operations free of payload decryption while preserving the envelope', async () => {
		const row = await queue.enqueue(makeRecord(makePayload(nextSessionId())));
		const envelope = rawRow(row.id)!.payload;
		const decryptSpy = vi.spyOn(crypto.subtle, 'decrypt');
		try {
			await expect(queue.getPendingCount()).resolves.toBe(1);
			await queue.updateStatus(row.id, 'syncing');
			// getPendingCount recovers the orphaned syncing row without decrypting.
			await expect(queue.getPendingCount()).resolves.toBe(1);

			const stored = rawRow(row.id)!;
			expect(stored.status).toBe('pending');
			expect(stored.payload).toEqual(envelope);
			expect(decryptSpy).not.toHaveBeenCalled();
		} finally {
			decryptSpy.mockRestore();
		}
	});

	it('prunes expired synced rows without decrypting their payloads', async () => {
		const row = await queue.enqueue(makeRecord(makePayload(nextSessionId())));
		await queue.updateStatus(row.id, 'synced');
		const oldSynced = {
			...rawRow(row.id)!,
			updatedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString()
		};
		seedRawRow(oldSynced);
		const decryptSpy = vi.spyOn(crypto.subtle, 'decrypt');
		try {
			await expect(flushQueue()).resolves.toEqual({ synced: 0, rejected: 0, failed: 0 });
			expect(rawRow(row.id)).toBeUndefined();
			expect(decryptSpy).not.toHaveBeenCalled();
		} finally {
			decryptSpy.mockRestore();
		}
	});

	it('drains encrypted rows with the original payload fields intact', async () => {
		const sessionId = nextSessionId();
		const payload = makePayload(sessionId);
		const row = await queue.enqueue(makeRecord(payload));

		await expect(flushQueue()).resolves.toEqual({ synced: 1, rejected: 0, failed: 0 });

		expect(mockedSubmit).toHaveBeenCalledTimes(1);
		expect(mockedSubmit).toHaveBeenCalledWith({
			sessionId,
			studentNumber: payload.studentNumber,
			gps: payload.gps,
			livenessEvidence: payload.livenessEvidence,
			liveFaceEmbedding: payload.liveFaceEmbedding,
			liveFaceImage: payload.liveFaceImage,
			scannedAt: payload.scannedAt,
			idempotencyKey: payload.idempotencyKey
		});
		const raw = rawRow(row.id)!;
		expect(raw.status).toBe('synced');
		expect(raw.payload).toMatchObject({
			v: 1,
			iv: expect.any(String),
			ciphertext: expect.any(String)
		});
		expect(JSON.stringify(raw)).not.toContain('LIVE_FACE_IMAGE_MARKER');
	});

	it('reads legacy plaintext rows and migrates them to encrypted storage', async () => {
		const sessionId = nextSessionId();
		const payload = makePayload(sessionId);
		const legacyRaw: StoredQueueRow = {
			id: 'legacy-row',
			type: 'attendance_scan',
			status: 'pending',
			payload: payload as unknown as Record<string, unknown>,
			createdAt: '2026-02-01T08:00:00.000Z',
			updatedAt: '2026-02-01T08:00:00.000Z',
			attempts: 2,
			maxAttempts: 25,
			lastError: null
		};
		seedRawRow(legacyRaw);

		const pending = await queue.getPending();

		expect(pending).toHaveLength(1);
		expect(pending[0].payload).toEqual(payload);
		expect(pending[0].attempts).toBe(2);
		const migrated = rawRow('legacy-row')!;
		expect(migrated.payload).toMatchObject({
			v: 1,
			iv: expect.any(String),
			ciphertext: expect.any(String)
		});
		expect(migrated.createdAt).toBe(legacyRaw.createdAt);
		expect(migrated.updatedAt).toBe(legacyRaw.updatedAt);
		expect(migrated.attempts).toBe(2);
		expect(JSON.stringify(migrated)).not.toContain('LIVE_FACE_IMAGE_MARKER');
		expect(JSON.stringify(migrated)).not.toContain('2024-0001');

		await expect(flushQueue()).resolves.toEqual({ synced: 1, rejected: 0, failed: 0 });
		expect(mockedSubmit).toHaveBeenCalledWith(
			expect.objectContaining({
				sessionId,
				liveFaceImage: 'LIVE_FACE_IMAGE_MARKER',
				livenessEvidence: evidence
			})
		);
	});

	it('rejects ciphertext transplanted to another queue row and preserves it', async () => {
		const source = await queue.enqueue(makeRecord(makePayload(nextSessionId())));
		const envelope = rawRow(source.id)!.payload;
		db.store('attendance_queue').clear();
		const transplanted: StoredQueueRow = {
			id: 'transplanted-row',
			type: 'attendance_scan',
			status: 'pending',
			payload: envelope,
			createdAt: '2026-02-01T08:00:00.000Z',
			updatedAt: '2026-02-01T08:00:00.000Z',
			attempts: 0,
			maxAttempts: 25,
			lastError: null
		};
		seedRawRow(transplanted);

		await expect(queue.getPending()).resolves.toEqual([]);

		const stored = rawRow('transplanted-row')!;
		expect(stored.status).toBe('rejected');
		expect(stored.lastError).toBe('queue_decryption_failed');
		expect(stored.payload).toEqual(envelope);

		const rejected = await queue.getRejected();
		expect(rejected).toHaveLength(1);
		expect(rejected[0]).toMatchObject({
			id: 'transplanted-row',
			status: 'rejected',
			lastError: 'queue_decryption_failed',
			payload: { sessionCode: 'Queued scan', studentNumber: '' }
		});
		expect(rawRow('transplanted-row')!.payload).toEqual(envelope);
	});

	it('preserves tampered ciphertext and marks the row rejected instead of retrying forever', async () => {
		const row = await queue.enqueue(makeRecord(makePayload(nextSessionId())));
		const original = rawRow(row.id)!;
		const tamperedPayload = {
			...original.payload,
			ciphertext: flipBase64Char(String(original.payload.ciphertext))
		};
		seedRawRow({ ...original, payload: tamperedPayload });

		await expect(flushQueue()).resolves.toEqual({ synced: 0, rejected: 1, failed: 0 });

		expect(mockedSubmit).not.toHaveBeenCalled();
		const stored = rawRow(row.id)!;
		expect(stored.status).toBe('rejected');
		expect(stored.lastError).toBe('queue_decryption_failed');
		expect(stored.payload).toEqual(tamperedPayload);
		const rejected = await queue.getRejected();
		expect(rejected[0].lastError).toBe('queue_decryption_failed');
		expect(JSON.stringify(stored)).not.toContain('LIVE_FACE_IMAGE_MARKER');
	});

	it('fails closed without writing a row when encryption fails', async () => {
		const spy = vi.spyOn(crypto.subtle, 'encrypt').mockRejectedValueOnce(new Error('boom'));
		try {
			await expect(
				queue.enqueue(makeRecord(makePayload(nextSessionId())))
			).rejects.toMatchObject({
				name: 'QueueCryptoError',
				code: 'queue_encryption_failed'
			});
		} finally {
			spy.mockRestore();
		}

		expect(queueRows()).toHaveLength(0);
		expect(db.idbPut).not.toHaveBeenCalled();
	});

	it('fails closed when WebCrypto is unavailable', async () => {
		const realCrypto = globalThis.crypto;
		vi.stubGlobal('crypto', undefined);
		try {
			await expect(
				queue.enqueue(makeRecord(makePayload(nextSessionId())))
			).rejects.toMatchObject({
				name: 'QueueCryptoError',
				code: 'queue_crypto_unavailable'
			});
		} finally {
			vi.stubGlobal('crypto', realCrypto);
		}

		expect(queueRows()).toHaveLength(0);
		expect(db.idbPut).not.toHaveBeenCalled();
	});

	it('preserves the envelope and rejects the row when the device key is missing (replaced)', async () => {
		const row = await queue.enqueue(makeRecord(makePayload(nextSessionId())));
		const envelope = rawRow(row.id)!.payload;
		db.store('face_keys').clear();

		await expect(queue.getPending()).resolves.toEqual([]);

		const stored = rawRow(row.id)!;
		expect(stored.status).toBe('rejected');
		expect(stored.lastError).toBe('queue_decryption_failed');
		expect(stored.payload).toEqual(envelope);
		const rejected = await queue.getRejected();
		expect(rejected[0]).toMatchObject({
			id: row.id,
			status: 'rejected',
			lastError: 'queue_decryption_failed',
			payload: { sessionCode: 'Queued scan' }
		});
	});

	it('fails closed and rejects the row when the stored key record is corrupt', async () => {
		const row = await queue.enqueue(makeRecord(makePayload(nextSessionId())));
		const envelope = rawRow(row.id)!.payload;
		db.store('face_keys').set('face-device-key', { id: 'face-device-key' });

		await expect(queue.getPending()).resolves.toEqual([]);

		const stored = rawRow(row.id)!;
		expect(stored.status).toBe('rejected');
		expect(stored.lastError).toBe('queue_crypto_unavailable');
		expect(stored.payload).toEqual(envelope);
		expect(db.store('face_keys').get('face-device-key')).toEqual({ id: 'face-device-key' });
		const rejected = await queue.getRejected();
		expect(rejected[0].lastError).toBe('queue_crypto_unavailable');
	});

	it('refuses metadata rewrites of legacy plaintext while encryption is unavailable', async () => {
		const payload = makePayload(nextSessionId());
		const legacyRaw: StoredQueueRow = {
			id: 'legacy-write-blocked',
			type: 'attendance_scan',
			status: 'pending',
			payload: payload as unknown as Record<string, unknown>,
			createdAt: '2026-02-01T08:00:00.000Z',
			updatedAt: '2026-02-01T08:00:00.000Z',
			attempts: 0,
			maxAttempts: 25,
			lastError: null
		};
		seedRawRow(legacyRaw);
		const realCrypto = globalThis.crypto;
		vi.stubGlobal('crypto', undefined);
		try {
			await expect(queue.updateStatus('legacy-write-blocked', 'synced')).rejects.toMatchObject({
				name: 'QueueCryptoError',
				code: 'queue_crypto_unavailable'
			});
		} finally {
			vi.stubGlobal('crypto', realCrypto);
		}

		expect(rawRow('legacy-write-blocked')).toEqual(legacyRaw);
	});

	it('leaves legacy plaintext untouched when encryption is unavailable and surfaces the failure', async () => {
		const payload = makePayload(nextSessionId());
		const legacyRaw: StoredQueueRow = {
			id: 'legacy-unavailable',
			type: 'attendance_scan',
			status: 'pending',
			payload: payload as unknown as Record<string, unknown>,
			createdAt: '2026-02-01T08:00:00.000Z',
			updatedAt: '2026-02-01T08:00:00.000Z',
			attempts: 0,
			maxAttempts: 25,
			lastError: null
		};
		seedRawRow(legacyRaw);
		const realCrypto = globalThis.crypto;
		vi.stubGlobal('crypto', undefined);
		let pending: QueuedScan[];
		try {
			pending = await queue.getPending();
		} finally {
			vi.stubGlobal('crypto', realCrypto);
		}

		expect(pending).toHaveLength(1);
		expect(pending[0].lastError).toBe('queue_crypto_unavailable');
		expect(pending[0].payload.sessionCode).toBe('Queued scan');
		const stored = rawRow('legacy-unavailable')!;
		expect(stored.status).toBe('pending');
		expect(stored.payload).toEqual(legacyRaw.payload);

		const migrated = await queue.getPending();
		expect(migrated).toHaveLength(1);
		expect(migrated[0].lastError).toBeNull();
		expect(rawRow('legacy-unavailable')!.payload).toMatchObject({
			v: 1,
			iv: expect.any(String),
			ciphertext: expect.any(String)
		});
	});
});
