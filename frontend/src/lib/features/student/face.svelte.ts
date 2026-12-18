// features/student/face.svelte.ts
// Face-embedding pull + encrypted cache (D29, offline-first.md §face_embeddings).
//
// Version-gated pull: GET /student/me/face-embedding?current_version=N.
// 200 carries the server's base64 blob whenever the versions differ (also
// when the client is ahead, e.g. after a DB reset, so a stale cache
// self-heals); 204 (client resolves to undefined) means the versions match;
// 404 face_embedding_not_found means no enrollment on file, so the cache is
// cleared (revocation). Every other failure resolves to `unavailable` — the
// pull must never break login.
//
// At rest the blob is AES-GCM encrypted under a non-extractable device key
// persisted as a CryptoKey in IndexedDB (structured-clone safe), generated
// once per device. Key creation is atomic (`add`), so tabs racing converge on
// one stored key. The face cache is re-pullable, so a pull failure leaves the
// last good blob untouched.
//
// Client-side embedding *compare* is a separate future slice (D30): the
// server now holds real encrypted embeddings, but the device cache is still
// not decrypted for local matching. A pull failure (including 503
// face_embedding_unavailable) leaves the last good cached blob untouched.

import { APIError, get, isMockMode } from '$lib/api/client';
import type { StudentFaceEmbeddingResponse } from '$lib/api/endpoints';
import { FACE_STORE, idbDelete, idbGet, idbPut } from '$lib/features/sync/db';
import { encryptBlob, getDeviceKey } from '$lib/features/sync/deviceCrypto';

export type FaceCacheState = 'current' | 'updated' | 'absent' | 'unavailable';
export type FaceCacheResult = { state: FaceCacheState; version: number | null };

export type FaceCacheRow = {
	student: string;
	version: number;
	iv: string;
	ciphertext: string;
	fetched_at: string;
};

export const faceCacheState = $state<FaceCacheResult>({ state: 'unavailable', version: null });

const readCachedVersion = async (student: string): Promise<number> => {
	const row = await idbGet<FaceCacheRow>(FACE_STORE, student).catch(() => undefined);
	return row?.version ?? 0;
};

// pullFaceEmbedding
// Version-gated pull keyed by account email (stable per account; the endpoint
// resolves identity from the JWT, so nothing identifying travels in the URL).
// When the account reports no enrollment the cached row is deleted instead of
// pulled — the request would 404 by design, and a revoked blob must not stay
// on the device.
export const pullFaceEmbedding = async (
	student: string,
	faceEnrolled: boolean
): Promise<FaceCacheResult> => {
	if (!faceEnrolled) {
		// Revocation: `/auth/me` is authoritative about enrollment, so drop the
		// device copy even though there is nothing to pull. `idbDelete` rejects
		// when IndexedDB is unavailable (private mode, unsupported browser) —
		// nothing can be cached there, so swallow it like the 404 path.
		await idbDelete(FACE_STORE, student).catch(() => undefined);
		return { state: 'absent', version: null };
	}
	if (isMockMode() || typeof indexedDB === 'undefined' || typeof crypto?.subtle === 'undefined') {
		return { state: 'unavailable', version: null };
	}
	const currentVersion = await readCachedVersion(student).catch(() => 0);
	let response: StudentFaceEmbeddingResponse | undefined;
	try {
		response = await get<StudentFaceEmbeddingResponse | undefined>('studentFaceEmbedding', {
			current_version: String(currentVersion)
		});
	} catch (error) {
		// Only the exact not-enrolled code clears the cache: any other 404
		// (or network failure) leaves the last good blob alone.
		if (error instanceof APIError && error.code === 'face_embedding_not_found') {
			await idbDelete(FACE_STORE, student).catch(() => undefined);
			return { state: 'absent', version: null };
		}
		return { state: 'unavailable', version: currentVersion > 0 ? currentVersion : null };
	}
	if (!response) return { state: 'current', version: currentVersion };
	try {
		const key = await getDeviceKey();
		const { iv, ciphertext } = await encryptBlob(key, response.embedding);
		await idbPut(FACE_STORE, {
			student,
			version: response.version,
			iv,
			ciphertext,
			fetched_at: new Date().toISOString()
		} satisfies FaceCacheRow);
		return { state: 'updated', version: response.version };
	} catch {
		return { state: 'unavailable', version: currentVersion > 0 ? currentVersion : null };
	}
};

// refreshFaceCache
// Fire-and-forget entry for the auth session hook: pulls, then publishes the
// outcome for the profile indicator. Never rejects.
export const refreshFaceCache = async (student: string, faceEnrolled: boolean): Promise<void> => {
	try {
		const result = await pullFaceEmbedding(student, faceEnrolled);
		faceCacheState.state = result.state;
		faceCacheState.version = result.version;
	} catch {
		faceCacheState.state = 'unavailable';
		faceCacheState.version = null;
	}
};
