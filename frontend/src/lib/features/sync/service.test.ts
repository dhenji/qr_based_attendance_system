import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { APIError, isMockMode } from '$lib/api/client';
import { submitAttendanceScan } from '$lib/features/liveness/service';
import type { LivenessEvidence } from '$lib/shared/types';
import {
	cacheSession,
	flushQueue,
	getCachedSession,
	newQueueId,
	queue,
	registerOutboxSync,
	retryDelayMs
} from './service';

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
	scannedAt: '2026-01-01T08:05:00Z',
	expiresAt: '2026-01-01T09:00:00Z'
});

const evidence: LivenessEvidence = {
	blinkDetected: true,
	headTurnLeft: true,
	headTurnRight: true,
	earSamples: [0.3],
	pnpEvidence: {}
};

let sessionSeq = 900;

const nextSessionId = (): number => {
	sessionSeq += 1;
	return sessionSeq;
};

const makePayload = (
	sessionId: number,
	overrides: Partial<Parameters<typeof queue.enqueue>[0]['payload']> = {}
): Parameters<typeof queue.enqueue>[0] => ({
	type: 'attendance_scan',
	payload: {
		sessionId,
		sessionCode: `S-${sessionId}`,
		studentNumber: '2024-0001',
		gps: null,
		livenessEvidence: evidence,
		scannedAt: '2026-01-01T08:05:00Z',
		...overrides
	}
});

// Queue rows outlive a test, so clear the actionable ones before each case.
const clearQueue = async (): Promise<void> => {
	const rows = [...(await queue.getPending()), ...(await queue.getRejected())];
	for (const row of rows) await queue.remove(row.id);
};

beforeEach(async () => {
	vi.clearAllMocks();
	mockedIsMockMode.mockReturnValue(false);
	mockedSubmit.mockResolvedValue(scanResult());
	await clearQueue();
});

afterEach(() => {
	Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('retryDelayMs', () => {
	it('doubles from 30s and caps at 30 minutes', () => {
		expect(retryDelayMs(0)).toBe(30_000);
		expect(retryDelayMs(1)).toBe(60_000);
		expect(retryDelayMs(4)).toBe(480_000);
		expect(retryDelayMs(5)).toBe(960_000);
		expect(retryDelayMs(6)).toBe(1_800_000);
		expect(retryDelayMs(10)).toBe(1_800_000);
		expect(retryDelayMs(-3)).toBe(30_000);
	});
});

describe('newQueueId', () => {
	it('returns distinct ids', () => {
		const ids = new Set(Array.from({ length: 50 }, () => newQueueId()));
		expect(ids.size).toBe(50);
		for (const id of ids) expect(id.length).toBeGreaterThan(0);
	});
});

describe('registerOutboxSync', () => {
	it('registers the Background Sync tag when the platform supports it', async () => {
		const register = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, 'serviceWorker', {
			configurable: true,
			value: { ready: Promise.resolve({ sync: { register } }) }
		});

		await registerOutboxSync();

		expect(register).toHaveBeenCalledWith('attendly-outbox');
	});

	it('never rejects when there is no service worker or SyncManager', async () => {
		await expect(registerOutboxSync()).resolves.toBeUndefined();

		Object.defineProperty(navigator, 'serviceWorker', {
			configurable: true,
			value: { ready: Promise.resolve({}) }
		});
		await expect(registerOutboxSync()).resolves.toBeUndefined();

		Object.defineProperty(navigator, 'serviceWorker', {
			configurable: true,
			value: { ready: Promise.reject(new Error('no registration')) }
		});
		await expect(registerOutboxSync()).resolves.toBeUndefined();
	});
});

describe('queue lifecycle', () => {
	it('enqueues a pending row with defaults and returns the oldest pending item', async () => {
		const sessionId = nextSessionId();
		const row = await queue.enqueue(makePayload(sessionId));

		expect(row).toMatchObject({
			type: 'attendance_scan',
			status: 'pending',
			attempts: 0,
			maxAttempts: 25,
			lastError: null,
			payload: { sessionId }
		});
		expect(row.createdAt).toBe(row.updatedAt);
		expect(Number.isNaN(Date.parse(row.createdAt))).toBe(false);

		const next = await queue.dequeue();
		expect(next?.id).toBe(row.id);
		expect(await queue.getPendingCount()).toBeGreaterThanOrEqual(1);
	});

	it('refuses to queue a second scan for a session that is still pending', async () => {
		const sessionId = nextSessionId();
		const first = await queue.enqueue(makePayload(sessionId, { studentNumber: '2024-0001' }));

		const duplicate = await queue.enqueue(makePayload(sessionId, { studentNumber: '2024-9999' }));

		expect(duplicate.id).toBe(first.id);
		expect(duplicate.payload.studentNumber).toBe('2024-0001');
		expect((await queue.getPending()).filter((row) => row.payload.sessionId === sessionId)).toHaveLength(
			1
		);
	});

	it('allows a fresh scan once the previous row is no longer pending', async () => {
		const sessionId = nextSessionId();
		const first = await queue.enqueue(makePayload(sessionId));
		await queue.updateStatus(first.id, 'synced');

		const second = await queue.enqueue(makePayload(sessionId));

		expect(second.id).not.toBe(first.id);
		expect(second.status).toBe('pending');
	});

	it('ignores status updates for unknown ids and removes rows on demand', async () => {
		await expect(queue.updateStatus('missing-id', 'synced')).resolves.toBeUndefined();

		const row = await queue.enqueue(makePayload(nextSessionId()));
		await queue.remove(row.id);

		const pending = await queue.getPending();
		expect(pending.some((entry) => entry.id === row.id)).toBe(false);
	});

	it('recovers rows stranded in syncing back to pending', async () => {
		const row = await queue.enqueue(makePayload(nextSessionId()));
		await queue.updateStatus(row.id, 'syncing');

		const pending = await queue.getPending();

		const recovered = pending.find((entry) => entry.id === row.id);
		expect(recovered?.status).toBe('pending');
	});
});

describe('flushQueue', () => {
	it('is a no-op in mock mode', async () => {
		mockedIsMockMode.mockReturnValue(true);
		await queue.enqueue(makePayload(nextSessionId()));

		await expect(flushQueue()).resolves.toEqual({ synced: 0, rejected: 0, failed: 0 });
		expect(mockedSubmit).not.toHaveBeenCalled();
	});

	it('drains oldest-first, tagging each replay with its idempotency key', async () => {
		const firstSession = nextSessionId();
		const secondSession = nextSessionId();

		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
			const first = await queue.enqueue(makePayload(firstSession));
			vi.setSystemTime(new Date('2026-01-01T00:00:01Z'));
			const second = await queue.enqueue(
				makePayload(secondSession, { idempotencyKey: 'client-key' })
			);
			vi.useRealTimers();

			await expect(flushQueue()).resolves.toEqual({ synced: 2, rejected: 0, failed: 0 });

			expect(mockedSubmit).toHaveBeenCalledTimes(2);
			expect(mockedSubmit.mock.calls[0][0]).toMatchObject({
				sessionId: firstSession,
				studentNumber: '2024-0001',
				gps: null,
				idempotencyKey: first.id
			});
			expect(mockedSubmit.mock.calls[1][0]).toMatchObject({
				sessionId: secondSession,
				idempotencyKey: 'client-key'
			});
			expect(await queue.getPending()).toHaveLength(0);
			expect(await queue.getRejected()).toHaveLength(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('forwards the optional embedding, image and GPS fields verbatim', async () => {
		const sessionId = nextSessionId();
		await queue.enqueue(
			makePayload(sessionId, {
				gps: { lat: 1.5, lng: 2.5, accuracy: 12 },
				liveFaceEmbedding: 'embedding',
				liveFaceImage: 'image'
			})
		);

		await flushQueue();

		expect(mockedSubmit).toHaveBeenCalledWith(
			expect.objectContaining({
				sessionId,
				gps: { lat: 1.5, lng: 2.5, accuracy: 12 },
				liveFaceEmbedding: 'embedding',
				liveFaceImage: 'image',
				livenessEvidence: evidence
			})
		);
	});

	it('marks server decisions terminal and keeps draining', async () => {
		const rejectedSession = nextSessionId();
		const syncedSession = nextSessionId();
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
			await queue.enqueue(makePayload(rejectedSession));
			vi.setSystemTime(new Date('2026-01-01T00:00:01Z'));
			await queue.enqueue(makePayload(syncedSession));
			vi.useRealTimers();

			mockedSubmit
				.mockRejectedValueOnce(new APIError('duplicate_scan', 'already recorded', undefined, 409))
				.mockResolvedValueOnce(scanResult());

			await expect(flushQueue()).resolves.toEqual({ synced: 1, rejected: 1, failed: 0 });

			const rejected = await queue.getRejected();
			expect(rejected).toHaveLength(1);
			expect(rejected[0].payload.sessionId).toBe(rejectedSession);
			expect(rejected[0].lastError).toBe('duplicate_scan');
			expect(await queue.getPending()).toHaveLength(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('stops at the first transient failure and retries it later', async () => {
		const firstSession = nextSessionId();
		const secondSession = nextSessionId();
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
			await queue.enqueue(makePayload(firstSession));
			vi.setSystemTime(new Date('2026-01-01T00:00:01Z'));
			await queue.enqueue(makePayload(secondSession));
			vi.useRealTimers();

			mockedSubmit.mockRejectedValueOnce(new APIError('network_error', 'offline'));

			await expect(flushQueue()).resolves.toEqual({ synced: 0, rejected: 0, failed: 1 });
			expect(mockedSubmit).toHaveBeenCalledTimes(1);

			const pending = await queue.getPending();
			expect(pending).toHaveLength(2);
			expect(pending[0].attempts).toBe(1);
			expect(pending[0].lastError).toBe('network_error');
			expect(pending[1].attempts).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('treats rate limits, timeouts, cancellations and 5xx as transient', async () => {
		const cases: APIError[] = [
			new APIError('rate_limited', 'slow down', undefined, 429),
			new APIError('request_timeout', 'timeout'),
			new APIError('request_cancelled', 'cancelled'),
			new APIError('internal_error', 'boom', undefined, 500)
		];

		for (const error of cases) {
			const sessionId = nextSessionId();
			await queue.enqueue(makePayload(sessionId));
			mockedSubmit.mockRejectedValueOnce(error);

			await expect(flushQueue()).resolves.toEqual({ synced: 0, rejected: 0, failed: 1 });

			const row = (await queue.getPending()).find((entry) => entry.payload.sessionId === sessionId);
			expect(row?.lastError).toBe(error.code);
			expect(row?.status).toBe('pending');
			await queue.remove(row!.id);
		}
	});

	it('treats a non-API failure as a network error', async () => {
		const sessionId = nextSessionId();
		await queue.enqueue(makePayload(sessionId));
		mockedSubmit.mockRejectedValueOnce(new Error('boom'));

		await expect(flushQueue()).resolves.toEqual({ synced: 0, rejected: 0, failed: 1 });

		const row = (await queue.getPending()).find((entry) => entry.payload.sessionId === sessionId);
		expect(row?.lastError).toBe('network_error');
		expect(row?.attempts).toBe(1);
	});

	it('gives up after maxAttempts transient failures', async () => {
		const sessionId = nextSessionId();
		await queue.enqueue(makePayload(sessionId));
		mockedSubmit.mockRejectedValue(new APIError('rate_limited', 'slow down', undefined, 429));

		for (let attempt = 0; attempt < 24; attempt += 1) await flushQueue();
		const stillPending = (await queue.getPending()).find(
			(entry) => entry.payload.sessionId === sessionId
		);
		expect(stillPending?.attempts).toBe(24);

		await flushQueue();

		expect(
			(await queue.getPending()).some((entry) => entry.payload.sessionId === sessionId)
		).toBe(false);
		const rejected = (await queue.getRejected()).find(
			(entry) => entry.payload.sessionId === sessionId
		);
		expect(rejected?.attempts).toBe(25);
		expect(rejected?.lastError).toBe('rate_limited');
	});
});

describe('cached sessions', () => {
	it('stores a session snapshot and matches a trimmed code', async () => {
		const sessionId = nextSessionId();
		const expiresAt = new Date(Date.now() + 3_600_000).toISOString();

		await cacheSession({
			session_id: sessionId,
			code: `CODE-${sessionId}`,
			course_code: 'CS101',
			course_name: 'Intro to CS',
			expires_at: expiresAt,
			scheduled_start_time: '2026-01-01T08:00:00Z',
			geofence: { radius: 50, lat: 1, lng: 2 },
			geofenceEnabled: true,
			isRemote: false
		});

		const cached = await getCachedSession(`  CODE-${sessionId} `);

		expect(cached).toMatchObject({
			session_id: sessionId,
			code: `CODE-${sessionId}`,
			course_code: 'CS101',
			course_name: 'Intro to CS',
			expires_at: expiresAt,
			scheduled_start_time: '2026-01-01T08:00:00Z',
			geofence: { radius: 50, lat: 1, lng: 2 },
			geofenceEnabled: true,
			isRemote: false
		});
		expect(Number.isNaN(Date.parse(cached!.cached_at))).toBe(false);
	});

	it('returns null for unknown and expired sessions', async () => {
		const sessionId = nextSessionId();
		await cacheSession({
			session_id: sessionId,
			code: `EXPIRED-${sessionId}`,
			course_code: 'CS101',
			course_name: 'Intro to CS',
			expires_at: new Date(Date.now() - 1_000).toISOString(),
			geofence: { radius: 50, lat: null, lng: null }
		});

		await expect(getCachedSession(`EXPIRED-${sessionId}`)).resolves.toBeNull();
		await expect(getCachedSession(`UNKNOWN-${sessionId}`)).resolves.toBeNull();
	});
});
