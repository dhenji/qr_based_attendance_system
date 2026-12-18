import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	idbDelete: vi.fn(async () => {}),
	idbGet: vi.fn(async () => undefined as unknown),
	idbPut: vi.fn(async () => {}),
	get: vi.fn()
}));

vi.mock('$lib/features/sync/db', () => ({
	FACE_STORE: 'face_embeddings',
	KEY_STORE: 'face_keys',
	idbAdd: vi.fn(async () => {}),
	idbDelete: mocks.idbDelete,
	idbGet: mocks.idbGet,
	idbPut: mocks.idbPut
}));

vi.mock('$lib/api/client', () => ({
	APIError: class APIError extends Error {},
	get: mocks.get,
	isMockMode: () => false
}));

import { pullFaceEmbedding } from './face.svelte';

describe('pullFaceEmbedding revocation', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('drops the cached row when /auth/me reports the account is not enrolled', async () => {
		const result = await pullFaceEmbedding('maria.delacruz@students.edu', false);

		expect(result).toEqual({ state: 'absent', version: null });
		expect(mocks.idbDelete).toHaveBeenCalledWith(
			'face_embeddings',
			'maria.delacruz@students.edu'
		);
		// No pull is attempted: the enrollment flag already answered it.
		expect(mocks.get).not.toHaveBeenCalled();
	});
});
