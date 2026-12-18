import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => {
	const keys = new Map<IDBValidKey, unknown>();
	const constraintError = (): Error => {
		const error = new Error('Key already exists');
		error.name = 'ConstraintError';
		return error;
	};
	return {
		keys,
		constraintError,
		idbGet: vi.fn(async (_storeName: string, key: IDBValidKey) => keys.get(key)),
		idbAdd: vi.fn(async (_storeName: string, value: unknown) => {
			const key = (value as { id: string }).id;
			if (keys.has(key)) throw constraintError();
			keys.set(key, value);
		})
	};
});

vi.mock('./db', () => ({
	KEY_STORE: 'face_keys',
	idbGet: db.idbGet,
	idbAdd: db.idbAdd,
	idbPut: vi.fn()
}));

import { DeviceCryptoError, decryptText, encryptBlob, getDeviceKey } from './deviceCrypto';

beforeEach(() => {
	vi.clearAllMocks();
	db.keys.clear();
	vi.stubGlobal('indexedDB', {});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('deviceCrypto', () => {
	it('creates one non-extractable AES-GCM device key and persists it with add()', async () => {
		const key = await getDeviceKey();

		expect(key.extractable).toBe(false);
		expect(key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
		expect(db.idbAdd).toHaveBeenCalledTimes(1);
		const stored = db.keys.get('face-device-key') as { id: string; key: CryptoKey };
		expect(stored.id).toBe('face-device-key');
		expect(stored.key).toBe(key);

		await expect(getDeviceKey()).resolves.toBe(key);
	});

	it('re-reads the winning key when another tab wins the add() race', async () => {
		const rival = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
			'encrypt',
			'decrypt'
		]);
		db.idbAdd.mockImplementationOnce(async () => {
			db.keys.set('face-device-key', { id: 'face-device-key', key: rival });
			throw db.constraintError();
		});

		const key = await getDeviceKey();

		expect(key).toBe(rival);
		expect(db.idbGet).toHaveBeenCalledTimes(2);
	});

	it('keeps the legacy face-cache blob shape readable by the shared key', async () => {
		const key = await getDeviceKey();
		const blob = await encryptBlob(key, 'FACEEMB1-BASE64-PAYLOAD');

		expect(Object.keys(blob).sort()).toEqual(['ciphertext', 'iv']);
		await expect(decryptText(key, blob)).resolves.toBe('FACEEMB1-BASE64-PAYLOAD');
	});

	it('single-flights concurrent key loads so callers share one key', async () => {
		const [first, second] = await Promise.all([getDeviceKey(), getDeviceKey()]);

		expect(first).toBe(second);
		expect(db.idbGet).toHaveBeenCalledTimes(1);
		expect(db.idbAdd).toHaveBeenCalledTimes(1);
	});

	it('serializes key creation behind the shared Web Lock when available', async () => {
		const request = vi.fn(
			async (_name: string, callback: (lock: { name: string }) => Promise<CryptoKey>) =>
				callback({ name: 'attendly-device-key' })
		);
		vi.stubGlobal('navigator', { locks: { request } });

		const [first, second] = await Promise.all([getDeviceKey(), getDeviceKey()]);

		expect(request).toHaveBeenCalledTimes(1);
		expect(request).toHaveBeenCalledWith('attendly-device-key', expect.any(Function));
		expect(first).toBe(second);
		expect(first.extractable).toBe(false);
	});

	it('fails closed when the stored key record is corrupt', async () => {
		db.keys.set('face-device-key', { id: 'face-device-key' });

		await expect(getDeviceKey()).rejects.toMatchObject({ code: 'key_unavailable' });
		expect(db.idbAdd).toHaveBeenCalledTimes(1);
		expect(db.keys.get('face-device-key')).toEqual({ id: 'face-device-key' });
	});

	it('fails closed when WebCrypto is unavailable', async () => {
		vi.stubGlobal('crypto', undefined);

		await expect(getDeviceKey()).rejects.toBeInstanceOf(DeviceCryptoError);
		await expect(getDeviceKey()).rejects.toMatchObject({ code: 'crypto_unavailable' });
		expect(db.idbAdd).not.toHaveBeenCalled();
	});

	it('uses an in-memory key when IndexedDB is unavailable', async () => {
		vi.unstubAllGlobals();

		const first = await getDeviceKey();
		const second = await getDeviceKey();

		expect(first).toBe(second);
		expect(first.extractable).toBe(false);
		expect(db.idbGet).not.toHaveBeenCalled();
		expect(db.idbAdd).not.toHaveBeenCalled();
	});
});
