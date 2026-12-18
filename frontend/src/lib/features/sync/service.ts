// features/sync/service.ts
// Offline scan outbox over IndexedDB (docs/architecture/offline-first.md).
//
// Real persistence by default: failed scan submissions enqueue with their
// device-time scanned_at and drain oldest-first through the live scan
// endpoint with X-Idempotency-Key = queue id (the backend keys idempotency
// on user_id:session_id:key, so replays never double-record). Server
// decisions (duplicate, mismatch, validation) are terminal (rejected +
// last_error); transient failures — network loss, 429 rate-limit, timeouts,
// 5xx — stay pending with exponential backoff.
//
// Queue payloads are AES-256-GCM encrypted at rest under the device key
// (queueCrypto.ts). Only retry/display metadata stays plaintext; legacy
// plaintext rows from earlier clients remain readable and are migrated the
// first time they are decoded. No write path falls back to plaintext.
//
// Two fallbacks share one code path: PUBLIC_MOCK_MODE=true and environments
// without IndexedDB (SSR, some private modes) use an in-memory map instead —
// same encrypted row shapes, lost on reload. flushQueue is a no-op in mock
// mode (there is no backend to drain into).

import { APIError, isMockMode } from '$lib/api/client';
import type { LivenessEvidence } from '$lib/shared/types';
import { submitAttendanceScan } from '$lib/features/liveness/service';
import { QUEUE_STORE, SESSION_STORE, idbDelete, idbGet, idbGetAll, idbPut } from './db';
import {
	QueueCryptoError,
	decryptQueuedPayload,
	encryptQueuedPayload,
	isQueuedPayloadEnvelope,
	looksLikeEncryptedPayload,
	type QueueCryptoErrorCode
} from './queueCrypto';

export type QueuedScanPayload = {
	sessionId: number;
	sessionCode: string;
	studentNumber: string;
	// Location is optional: scans against sessions with no geofence (remote,
	// disabled, or no classroom coordinates) do not collect GPS.
	gps: { lat: number; lng: number; accuracy: number } | null;
	livenessEvidence: LivenessEvidence;
	liveFaceEmbedding?: string;
	liveFaceImage?: string;
	scannedAt: string;
	idempotencyKey?: string;
};

export type QueuedScanStatus = 'pending' | 'syncing' | 'synced' | 'rejected';

export type QueuedScan = {
	id: string;
	type: 'attendance_scan';
	status: QueuedScanStatus;
	payload: QueuedScanPayload;
	createdAt: string;
	updatedAt: string;
	attempts: number;
	maxAttempts: number;
	lastError: string | null;
};

// Persisted row shape. `payload` is normally an encrypted envelope; it stays
// `unknown` because pre-upgrade clients wrote the scan object in plaintext and
// those rows must remain readable.
type StoredQueueRow = Omit<QueuedScan, 'payload'> & {
	payload: unknown;
};

export type CachedSession = {
	session_id: number;
	code: string;
	course_code: string;
	course_name: string;
	expires_at: string;
	// Actual scheduled class start time (UTC ISO). Cached separately from
	// expires_at so the offline confirmation screen shows the real class start
	// instead of the scan-window expiry. Optional for entries cached by older
	// clients; those fall back to expires_at.
	scheduled_start_time?: string;
	// Actual scheduled class end time (UTC ISO). Cached separately from
	// expires_at so the offline confirmation screen shows the real class end
	// instead of the scan-window expiry. Optional for entries cached by older
	// clients; those fall back to expires_at.
	scheduled_end_time?: string;
	// Immutable per-session attempt cap (0 = unlimited). Safe to cache
	// because it never changes after the session is created — unlike the
	// remaining count, which the offline path must NOT cache (it goes
	// stale by design and the server re-decides on sync). Optional for
	// entries cached before the attempt-metadata contract.
	attendance_attempt_limit?: number;
	// Center null = no classroom coordinates (mirrors VerifyGeofence); the
	// scan pre-check skips geofence in that case, same as the server.
	geofence: { radius: number; lat: number | null; lng: number | null; uncertaintyCapMeters?: number; gpsHardFloorMeters?: number; gpsReviewAccuracyThreshold?: number };
	// Cached so the offline path can decide whether location is required
	// without re-deriving it from the (possibly stale) geofence center.
	geofenceEnabled?: boolean;
	isRemote?: boolean;
	cached_at: string;
};

// Synced rows are history, not work: prune them a week after they land so
// the store stays bounded to genuinely actionable items.
const SYNCED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 25;
const UNREADABLE_SESSION_CODE = 'Queued scan';

// Retry delay: min(30s * 2^retry_count, 30 minutes) per offline-first.md.
export const retryDelayMs = (retryCount: number): number =>
	Math.min(30_000 * 2 ** Math.max(0, retryCount), 30 * 60 * 1000);

// registerOutboxSync
// Best-effort Background Sync wake-up so a browser-restart or worker wake can
// nudge open pages to drain. The worker only relays FLUSH_OUTBOX messages —
// the authed replay stays in flushQueue (the worker cannot read the
// localStorage token). Never rejects; unsupported browsers just skip it.
export const registerOutboxSync = async (): Promise<void> => {
	try {
		if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
		const registration = await navigator.serviceWorker.ready;
		const syncManager = (
			registration as ServiceWorkerRegistration & {
				sync?: { register: (tag: string) => Promise<void> };
			}
		).sync;
		if (!syncManager) return;
		await syncManager.register('attendly-outbox');
	} catch (error) {
		// No service worker / SyncManager (Firefox, iOS): the page-driven
		// online-event and retry-timer paths already cover the drain. Log at
		// debug so a real registration failure (e.g. quota) is diagnosable
		// instead of silent.
		console.debug('[sync] Background Sync registration skipped:', error);
	}
};

// In-memory fallback (mock mode or no IndexedDB): same encrypted row shapes,
// lost on reload. The device key is held in memory for the same lifetime.
const memoryQueue = new Map<string, StoredQueueRow>();
const memorySessions = new Map<number, CachedSession>();
let idbUnusable = false;

// Cross-tab drain coordination. Web Locks (see flushQueue) is the primary
// guard; BroadcastChannel is the fallback signal so tabs that cannot acquire a
// lock at least know another tab is draining and skip their own run.
let remoteDraining = false;
let drainChannel: BroadcastChannel | null = null;
if (typeof BroadcastChannel !== 'undefined') {
	try {
		drainChannel = new BroadcastChannel('attendly-outbox-drain');
		drainChannel.onmessage = (event: MessageEvent) => {
			const data = event.data as { type?: unknown } | null;
			if (data?.type === 'drain-start') remoteDraining = true;
			else if (data?.type === 'drain-end') remoteDraining = false;
		};
	} catch {
		drainChannel = null;
	}
}

const broadcastDrain = (type: 'drain-start' | 'drain-end'): void => {
	try {
		drainChannel?.postMessage({ type });
	} catch {
		// ignore
	}
};

const useMemory = (): boolean => isMockMode() || idbUnusable || typeof indexedDB === 'undefined';

const idbOrMemory = async <T>(fn: () => Promise<T>, fallback: () => T): Promise<T> => {
	if (useMemory()) return fallback();
	try {
		return await fn();
	} catch {
		idbUnusable = true;
		return fallback();
	}
};

// --- Queue storage -----------------------------------------------------------

const nowIso = (): string => new Date().toISOString();

// Queue/idempotency ids: crypto UUIDs when available; the fallback mixes a
// timestamp, a per-session counter, and randomness so two rapid offline scans
// can never share an id (bare Math.random() could collide and the second
// scan would reuse the first scan's idempotency key on replay).
let fallbackSeq = 0;
export const newQueueId = (): string => {
	if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
	fallbackSeq += 1;
	return `q-${Date.now().toString(36)}-${fallbackSeq.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

const codecOptions = () => ({ memoryOnly: useMemory() });

const listRawRows = (): Promise<StoredQueueRow[]> =>
	idbOrMemory(
		() => idbGetAll<StoredQueueRow>(QUEUE_STORE),
		() => [...memoryQueue.values()]
	);

const getRawRow = (id: string): Promise<StoredQueueRow | undefined> =>
	idbOrMemory(
		() => idbGet<StoredQueueRow>(QUEUE_STORE, id),
		() => memoryQueue.get(id)
	);

const writeRawRow = (row: StoredQueueRow): Promise<void> =>
	idbOrMemory(
		() => idbPut(QUEUE_STORE, row),
		() => void memoryQueue.set(row.id, row)
	);

const deleteRawRow = (id: string): Promise<void> =>
	idbOrMemory(
		() => idbDelete(QUEUE_STORE, id),
		() => void memoryQueue.delete(id)
	);

const byOldest = <T extends { createdAt: string; id: string }>(a: T, b: T): number =>
	a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt);

const isPlaintextPayload = (value: unknown): value is QueuedScanPayload =>
	!!value &&
	typeof value === 'object' &&
	!Array.isArray(value) &&
	!looksLikeEncryptedPayload(value);

// decodeStoredRow
// Returns the public (decrypted) row. Encrypted rows are decrypted in memory;
// legacy plaintext rows are encrypted and written back before returning, so a
// read is also the migration point. Throws QueueCryptoError when the envelope
// cannot be read — callers must preserve the stored payload.
const decodeStoredRow = async (raw: StoredQueueRow): Promise<QueuedScan> => {
	if (isQueuedPayloadEnvelope(raw.payload)) {
		const payload = await decryptQueuedPayload<QueuedScanPayload>(
			raw,
			raw.payload,
			codecOptions()
		);
		if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
			throw new QueueCryptoError('queue_decryption_failed', 'Queued scan payload is invalid');
		}
		return { ...raw, payload };
	}

	if (looksLikeEncryptedPayload(raw.payload)) {
		throw new QueueCryptoError(
			'queue_decryption_failed',
			'Unsupported or malformed encrypted queue payload'
		);
	}

	if (!isPlaintextPayload(raw.payload)) {
		throw new QueueCryptoError('queue_decryption_failed', 'Queued scan payload is invalid');
	}

	const payload = raw.payload;
	const envelope = await encryptQueuedPayload(raw, payload, codecOptions());
	await writeRawRow({ ...raw, payload: envelope });
	return { ...raw, payload };
};

const ensureEncryptedRow = async (raw: StoredQueueRow): Promise<StoredQueueRow> => {
	if (isQueuedPayloadEnvelope(raw.payload)) return raw;
	// Preserve an unsupported/malformed envelope verbatim: metadata-only writes
	// must never replace ciphertext with plaintext or discard it.
	if (looksLikeEncryptedPayload(raw.payload)) return raw;
	if (!isPlaintextPayload(raw.payload)) {
		throw new QueueCryptoError('queue_encryption_failed', 'Queued scan payload is invalid');
	}
	const envelope = await encryptQueuedPayload(raw, raw.payload, codecOptions());
	return { ...raw, payload: envelope };
};

type RowMetadataPatch = Partial<
	Pick<StoredQueueRow, 'status' | 'updatedAt' | 'attempts' | 'lastError'>
>;

const writeRowMetadata = async (raw: StoredQueueRow, patch: RowMetadataPatch): Promise<void> => {
	const safe = await ensureEncryptedRow(raw);
	await writeRawRow({ ...safe, ...patch });
};

const decodeErrorCode = (error: unknown): QueueCryptoErrorCode =>
	error instanceof QueueCryptoError ? error.code : 'queue_decryption_failed';

// Marks a row whose payload cannot be decoded as rejected without touching the
// ciphertext. Legacy plaintext rows are left untouched: rewriting their
// metadata would persist plaintext, so those stay pending until encryption is
// available again. Returns whether the metadata write happened.
const rejectUnreadableRow = async (
	raw: StoredQueueRow,
	code: QueueCryptoErrorCode
): Promise<boolean> => {
	if (!isQueuedPayloadEnvelope(raw.payload) && !looksLikeEncryptedPayload(raw.payload)) {
		return false;
	}
	// Already surfaced and preserved; avoid rewriting updatedAt on every read.
	if (raw.status === 'rejected' && raw.lastError === code) return true;
	try {
		await writeRawRow({
			...raw,
			status: 'rejected',
			updatedAt: nowIso(),
			lastError: code
		});
		return true;
	} catch {
		return false;
	}
};

const placeholderEvidence = (): LivenessEvidence => ({
	blinkDetected: false,
	headTurnLeft: false,
	headTurnRight: false,
	earSamples: [],
	pnpEvidence: {}
});

// Display-only stand-in for an unreadable row. It carries no decrypted
// biometric/location data, just enough for the pending/rejected cards.
const unreadableQueuedScan = (
	raw: StoredQueueRow,
	code: QueueCryptoErrorCode,
	status: QueuedScanStatus = raw.status
): QueuedScan => ({
	...raw,
	status,
	lastError: code,
	payload: {
		sessionId: 0,
		sessionCode: UNREADABLE_SESSION_CODE,
		studentNumber: '',
		gps: null,
		livenessEvidence: placeholderEvidence(),
		scannedAt: raw.createdAt
	}
});

// Single-flight guard for flushQueue: the per-page `flushing` flags don't span
// callers (the scan page's online drain vs History's "Sync now"), and two
// loops racing over one row is how a recorded scan got painted as a spurious
// "Rejected · duplicate_scan" card. A concurrent second caller simply finds
// its work already in flight.
let draining = false;

// recoverOrphanedSyncing
// A drain stamps rows 'syncing' before its POST and only back-converts them on
// a failure observed while the process is alive. If the tab dies mid-drain
// (reload, crash, laptop sleep) those rows are stranded forever: the drain
// filter reads 'pending' only, yet they keep counting as "N pending" in the
// banner, every flush returns {0,0,0}, and enqueue treats them as
// already-queued — silently discarding a fresh scan's payload. Normalize them
// back to pending; rows genuinely mid-drain are protected by `draining`.
const recoverOrphanedSyncing = async (): Promise<void> => {
	if (draining) return;
	const rows = await listRawRows();
	for (const row of rows) {
		if (row.status === 'syncing') {
			try {
				await writeRowMetadata(row, { status: 'pending', updatedAt: nowIso() });
			} catch {
				// A legacy plaintext row cannot be rewritten while encryption is
				// unavailable; leave it untouched (still counted as pending).
			}
		}
	}
};

// queue
// Offline scan outbox. Enqueue is duplicate-safe: a scan for a session that
// already has a pending/syncing item returns the existing item instead of
// queueing twice (spec: local duplicate check).
export const queue = {
	// Enqueue a completed scan submission for later sync
	enqueue: async (record: Omit<QueuedScan, 'id' | 'createdAt' | 'updatedAt' | 'attempts' | 'maxAttempts' | 'status' | 'lastError'>): Promise<QueuedScan> => {
		const rows = (await listRawRows()).filter(
			(row) => row.status === 'pending' || row.status === 'syncing'
		);
		for (const raw of rows) {
			let existing: QueuedScan;
			try {
				existing = await decodeStoredRow(raw);
			} catch (error) {
				// A corrupt row must not block a fresh scan; surface it as
				// rejected where its ciphertext can be preserved.
				await rejectUnreadableRow(raw, decodeErrorCode(error));
				continue;
			}
			if (existing.payload.sessionId === record.payload.sessionId) return existing;
		}

		const id = newQueueId();
		const createdAt = nowIso();
		// Encrypt before persisting: an unavailable key/crypto fails the
		// enqueue instead of falling back to a plaintext row.
		const envelope = await encryptQueuedPayload(
			{ id, type: record.type },
			record.payload,
			codecOptions()
		);
		const row: StoredQueueRow = {
			id,
			type: record.type,
			status: 'pending',
			payload: envelope,
			createdAt,
			updatedAt: createdAt,
			attempts: 0,
			maxAttempts: DEFAULT_MAX_ATTEMPTS,
			lastError: null
		};
		await writeRawRow(row);
		// Nudge a future worker wake-up; never breaks the enqueue itself.
		void registerOutboxSync().catch(() => undefined);
		return { ...row, payload: record.payload };
	},

	// Oldest pending item (next to sync)
	dequeue: async (): Promise<QueuedScan | null> => {
		const rows = (await listRawRows())
			.filter((row) => row.status === 'pending')
			.sort(byOldest);
		for (const raw of rows) {
			try {
				return await decodeStoredRow(raw);
			} catch (error) {
				await rejectUnreadableRow(raw, decodeErrorCode(error));
			}
		}
		return null;
	},

	// Update record status
	updateStatus: async (id: string, status: QueuedScanStatus): Promise<void> => {
		const row = await getRawRow(id);
		if (!row) return;
		await writeRowMetadata(row, { status, updatedAt: nowIso() });
	},

	// All pending (or mid-sync) records, oldest first
	getPending: async (): Promise<QueuedScan[]> => {
		await recoverOrphanedSyncing();
		const rows = (await listRawRows())
			.filter((row) => row.status === 'pending' || row.status === 'syncing')
			.sort(byOldest);
		const pending: QueuedScan[] = [];
		for (const raw of rows) {
			try {
				pending.push(await decodeStoredRow(raw));
			} catch (error) {
				const code = decodeErrorCode(error);
				const rejected = await rejectUnreadableRow(raw, code);
				if (!rejected) pending.push(unreadableQueuedScan(raw, code));
			}
		}
		return pending;
	},

	// Actionable queue depth for the scan banner (pending + syncing only).
	// Rejected rows have their own card with Retry/Discard, so they are
	// excluded here to avoid double-counting the same record twice. This is
	// metadata-only: it never decrypts the (possibly large) payload.
	getPendingCount: async (): Promise<number> => {
		await recoverOrphanedSyncing();
		const rows = await listRawRows();
		return rows.filter((row) => row.status === 'pending' || row.status === 'syncing').length;
	},

	// Rejected items stay visible until the student discards them
	getRejected: async (): Promise<QueuedScan[]> => {
		const rows = (await listRawRows())
			.filter((row) => row.status === 'rejected')
			.sort(byOldest);
		const rejected: QueuedScan[] = [];
		for (const raw of rows) {
			try {
				rejected.push(await decodeStoredRow(raw));
			} catch (error) {
				const code = decodeErrorCode(error);
				await rejectUnreadableRow(raw, code);
				rejected.push(unreadableQueuedScan(raw, code, 'rejected'));
			}
		}
		return rejected;
	},

	// Discard a rejected (or stale pending) item
	remove: async (id: string): Promise<void> => {
		await deleteRawRow(id);
	}
};

// `faceMatchScore` is passed straight through, undefined included:
// `submitAttendanceScan` substitutes FACE_MATCH_SCORE_PLACEHOLDER when it is
// missing, so the field is always sent. Building the body conditionally here
// (as this used to) is what let a required backend field go missing on replay
// and marked queued scans terminally `rejected`.
const toScanBody = (payload: QueuedScanPayload) => ({
	sessionId: payload.sessionId,
	studentNumber: payload.studentNumber,
	gps: payload.gps ?? null,
	livenessEvidence: payload.livenessEvidence,
	liveFaceEmbedding: payload.liveFaceEmbedding,
	liveFaceImage: payload.liveFaceImage,
	scannedAt: payload.scannedAt,
});

// Transient API failures worth another attempt: offline, 429 rate-limit,
// timeouts, cancellations, and 5xx. Everything else the server decided
// (duplicate, mismatch, validation) is terminal. Offline (network_error)
// stays pending the same way it always did via the non-APIError else-branch
// — naming it here only documents the intent after the fetch wrapper started
// emitting it as an APIError.
const isTransientApiError = (error: APIError): boolean => {
	if (
		error.code === 'network_error' ||
		error.code === 'rate_limited' ||
		error.code === 'request_timeout' ||
		error.code === 'request_cancelled'
	)
		return true;
	if (error.status !== undefined && error.status >= 500) return true;
	return false;
};

const markRejected = async (id: string, lastError: string): Promise<void> => {
	const row = await getRawRow(id);
	if (row) {
		await writeRowMetadata(row, { status: 'rejected', updatedAt: nowIso(), lastError });
	}
};

const markPendingForRetry = async (
	id: string,
	lastError: string
): Promise<'rejected' | 'pending'> => {
	const row = await getRawRow(id);
	if (!row) return 'pending';
	const attempts = row.attempts + 1;
	if (attempts >= row.maxAttempts) {
		await writeRowMetadata(row, {
			status: 'rejected',
			updatedAt: nowIso(),
			attempts,
			lastError
		});
		return 'rejected';
	}
	await writeRowMetadata(row, {
		status: 'pending',
		updatedAt: nowIso(),
		attempts,
		lastError
	});
	return 'pending';
};

// drainOnce
// Inner drain implementation. Assumes the caller holds the single-flight
// guard (either the in-process `draining` flag or the cross-tab Web Lock).
// Drain pending items oldest-first through the live scan endpoint, one
// idempotent replay each (X-Idempotency-Key = queue id). Stops at the first
// transient failure — the rest would fail the same way — and leaves backoff
// scheduling to the caller via retryDelayMs.
const drainOnce = async (): Promise<{ synced: number; rejected: number; failed: number }> => {
	if (isMockMode()) return { synced: 0, rejected: 0, failed: 0 };
	if (draining) return { synced: 0, rejected: 0, failed: 0 };
	draining = true;
	try {
		await recoverOrphanedSyncing();
		const pending = (await listRawRows())
			.filter((row) => row.status === 'pending')
			.sort(byOldest);
		let synced = 0;
		let rejected = 0;
		let failed = 0;
		for (const raw of pending) {
			let item: QueuedScan;
			try {
				item = await decodeStoredRow(raw);
			} catch (error) {
				// Undecryptable evidence is preserved (never deleted or
				// overwritten) and surfaced as a rejected row the student can
				// retry or discard. A legacy plaintext row whose migration
				// fails cannot be rewritten at all, so it stays pending.
				if (await rejectUnreadableRow(raw, decodeErrorCode(error))) rejected += 1;
				else failed += 1;
				continue;
			}
			await queue.updateStatus(item.id, 'syncing');
			try {
				await submitAttendanceScan({
					...toScanBody(item.payload),
					idempotencyKey: item.payload.idempotencyKey || item.id
				});
				await queue.updateStatus(item.id, 'synced');
				synced += 1;
			} catch (error) {
				if (error instanceof APIError && !isTransientApiError(error)) {
					// The server decided: terminal, with its reason code preserved
					// for the user-facing message.
					await markRejected(item.id, error.code);
					rejected += 1;
				} else {
					// Still offline — or throttled/timed-out/5xx: back to pending
					// with backoff; stop draining. A 429 must never burn queued
					// evidence the way a decision code does.
					const lastError = error instanceof APIError ? error.code : 'network_error';
					const outcome = await markPendingForRetry(item.id, lastError);
					if (outcome === 'rejected') rejected += 1;
					else failed += 1;
					break;
				}
			}
		}
		await pruneSynced();
		return { synced, rejected, failed };
	} finally {
		draining = false;
	}
};

// flushQueue
// Cross-tab single-flight wrapper around drainOnce. Uses the Web Locks API
// when available so two browser tabs cannot drain the same IndexedDB queue
// concurrently; falls back to the in-process guard on unsupported browsers
// (Firefox, older Safari), where the existing per-tab guard still applies.
export const flushQueue = async (): Promise<{ synced: number; rejected: number; failed: number }> => {
	if (isMockMode()) return { synced: 0, rejected: 0, failed: 0 };
	if (remoteDraining) return { synced: 0, rejected: 0, failed: 0 };

	const locks = (typeof navigator !== 'undefined'
		? (navigator as Navigator & {
				locks?: {
					request: (
						name: string,
						options: { ifAvailable: boolean },
						callback: (lock: unknown) => Promise<void>
					) => Promise<void>;
				};
			}).locks
		: undefined);

	if (locks) {
		let result: { synced: number; rejected: number; failed: number } = {
			synced: 0,
			rejected: 0,
			failed: 0
		};
		let started = false;
		await locks.request(
			'attendly-outbox-drain',
			{ ifAvailable: true },
			async (lock: unknown) => {
				if (!lock) return;
				started = true;
				broadcastDrain('drain-start');
				result = await drainOnce();
			}
		);
		if (started) broadcastDrain('drain-end');
		return result;
	}

	broadcastDrain('drain-start');
	try {
		return await drainOnce();
	} finally {
		broadcastDrain('drain-end');
	}
};

const pruneSynced = async (): Promise<void> => {
	const cutoff = Date.now() - SYNCED_RETENTION_MS;
	const rows = await listRawRows();
	for (const row of rows) {
		if (row.status === 'synced' && Date.parse(row.updatedAt) < cutoff) {
			await deleteRawRow(row.id);
		}
	}
};

// --- Session cache ------------------------------------------------------------
// Snapshots of verified session configs so a student who verified the code
// and then lost signal can still complete the scan offline. Freshness = the
// session's own expires_at: an entry for a closed session is never reused.

export const cacheSession = async (entry: Omit<CachedSession, 'cached_at'>): Promise<void> => {
	const row: CachedSession = { ...entry, cached_at: nowIso() };
	await idbOrMemory(
		() => idbPut(SESSION_STORE, row),
		() => void memorySessions.set(row.session_id, row)
	);
};

export const getCachedSession = async (code: string): Promise<CachedSession | null> => {
	const normalized = code.trim();
	const rows: CachedSession[] = await idbOrMemory(
		() => idbGetAll<CachedSession>(SESSION_STORE),
		() => [...memorySessions.values()]
	);
	const match = rows.find((entry) => entry.code === normalized) ?? null;
	if (!match) return null;
	if (Date.parse(match.expires_at) <= Date.now()) return null;
	return match;
};
