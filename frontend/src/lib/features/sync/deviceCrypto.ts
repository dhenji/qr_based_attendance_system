// features/sync/deviceCrypto.ts
// Device-scoped WebCrypto helpers (AES-256-GCM under a non-extractable key
// persisted in IndexedDB). Shared by the cached face-embedding store and the
// encrypted offline attendance queue so there is one key/cipher implementation.
//
// The key record keeps the existing `face-device-key` id and `face_keys` store
// so cached embeddings written before this module existed remain readable.
// Key creation uses IndexedDB `add()` (atomic, cross-tab) so tabs racing to
// create a key converge on one stored key instead of overwriting each other.

import { KEY_STORE, idbAdd, idbGet } from './db';

export type DeviceCryptoErrorCode =
	| 'crypto_unavailable'
	| 'key_unavailable'
	| 'invalid_envelope'
	| 'encryption_failed'
	| 'decryption_failed';

export class DeviceCryptoError extends Error {
	readonly code: DeviceCryptoErrorCode;

	constructor(code: DeviceCryptoErrorCode, message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = 'DeviceCryptoError';
		this.code = code;
	}
}

export type EncryptedBlob = {
	iv: string;
	ciphertext: string;
};

export type EncryptedEnvelope = EncryptedBlob & {
	v: 1;
};

export type DeviceKeyOptions = {
	// The in-memory queue fallback (mock mode, no IndexedDB) is not at rest;
	// it still encrypts with an in-memory key so there is no plaintext path.
	memoryOnly?: boolean;
};

type StoredDeviceKey = {
	id: string;
	key: CryptoKey;
};

const DEVICE_KEY_ID = 'face-device-key';
const DEVICE_KEY_LOCK = 'attendly-device-key';
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

const getCrypto = (): Crypto => {
	const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
	if (!cryptoApi?.subtle || typeof cryptoApi.getRandomValues !== 'function') {
		throw new DeviceCryptoError(
			'crypto_unavailable',
			'Secure device encryption is unavailable in this browser'
		);
	}
	return cryptoApi;
};

const bytesToBase64 = (bytes: Uint8Array): string => {
	let text = '';
	for (let index = 0; index < bytes.length; index += 0x8000) {
		text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
	}
	return btoa(text);
};

const base64ToBytes = (value: string): Uint8Array<ArrayBuffer> => {
	try {
		const binary = atob(value);
		const bytes = new Uint8Array(new ArrayBuffer(binary.length));
		for (let index = 0; index < binary.length; index += 1) {
			bytes[index] = binary.charCodeAt(index);
		}
		return bytes;
	} catch (error) {
		throw new DeviceCryptoError('invalid_envelope', 'Encrypted value is not valid base64', {
			cause: error
		});
	}
};

const withDeviceKeyLock = async <T>(run: () => Promise<T>): Promise<T> => {
	const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
	if (locks?.request) {
		return locks.request(DEVICE_KEY_LOCK, async () => run()) as Promise<T>;
	}
	return run();
};

const generateDeviceKey = async (): Promise<CryptoKey> => {
	const cryptoApi = getCrypto();
	return cryptoApi.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
		'encrypt',
		'decrypt'
	]);
};

const isConstraintError = (error: unknown): boolean => {
	if (!error || typeof error !== 'object') return false;
	return (error as { name?: unknown }).name === 'ConstraintError';
};

const loadOrCreateDeviceKey = async (): Promise<CryptoKey> => {
	const existing = await idbGet<StoredDeviceKey>(KEY_STORE, DEVICE_KEY_ID);
	if (existing?.key) return existing.key;

	const key = await generateDeviceKey();
	try {
		// `add` fails atomically if another tab stored a key after our read.
		await idbAdd(KEY_STORE, { id: DEVICE_KEY_ID, key } satisfies StoredDeviceKey);
		return key;
	} catch (error) {
		if (!isConstraintError(error)) throw error;
		const raced = await idbGet<StoredDeviceKey>(KEY_STORE, DEVICE_KEY_ID);
		if (raced?.key) return raced.key;
		throw new DeviceCryptoError('key_unavailable', 'Unable to load the device encryption key', {
			cause: error
		});
	}
};

let memoryDeviceKey: CryptoKey | null = null;
let inFlightMemoryKey: Promise<CryptoKey> | null = null;
let inFlightPersistentKey: Promise<CryptoKey> | null = null;

const loadOrCreateMemoryKey = async (): Promise<CryptoKey> => {
	if (memoryDeviceKey) return memoryDeviceKey;
	const key = await generateDeviceKey();
	memoryDeviceKey = key;
	return key;
};

export const getDeviceKey = (options: DeviceKeyOptions = {}): Promise<CryptoKey> => {
	if (options.memoryOnly || typeof indexedDB === 'undefined') {
		if (!inFlightMemoryKey) {
			inFlightMemoryKey = loadOrCreateMemoryKey().finally(() => {
				inFlightMemoryKey = null;
			});
		}
		return inFlightMemoryKey;
	}

	if (!inFlightPersistentKey) {
		inFlightPersistentKey = withDeviceKeyLock(loadOrCreateDeviceKey)
			.catch((error) => {
				if (error instanceof DeviceCryptoError) throw error;
				throw new DeviceCryptoError('key_unavailable', 'Unable to load the device encryption key', {
					cause: error
				});
			})
			.finally(() => {
				inFlightPersistentKey = null;
			});
	}
	return inFlightPersistentKey;
};

export const encryptText = async (
	key: CryptoKey,
	plaintext: string,
	aad?: string
): Promise<EncryptedBlob> => {
	const cryptoApi = getCrypto();
	try {
		const iv = cryptoApi.getRandomValues(new Uint8Array(GCM_IV_BYTES));
		const algorithm: AesGcmParams = { name: 'AES-GCM', iv };
		if (aad !== undefined) algorithm.additionalData = new TextEncoder().encode(aad);
		const ciphertext = await cryptoApi.subtle.encrypt(
			algorithm,
			key,
			new TextEncoder().encode(plaintext)
		);
		return {
			iv: bytesToBase64(iv),
			ciphertext: bytesToBase64(new Uint8Array(ciphertext))
		};
	} catch (error) {
		if (error instanceof DeviceCryptoError) throw error;
		throw new DeviceCryptoError('encryption_failed', 'Unable to encrypt data', { cause: error });
	}
};

export const decryptText = async (
	key: CryptoKey,
	blob: EncryptedBlob,
	aad?: string
): Promise<string> => {
	const cryptoApi = getCrypto();
	try {
		const iv = base64ToBytes(blob.iv);
		if (iv.length !== GCM_IV_BYTES) {
			throw new DeviceCryptoError('invalid_envelope', 'Encrypted value has an invalid IV');
		}
		const ciphertext = base64ToBytes(blob.ciphertext);
		if (ciphertext.length < GCM_TAG_BYTES) {
			throw new DeviceCryptoError('invalid_envelope', 'Encrypted value is truncated');
		}
		const algorithm: AesGcmParams = { name: 'AES-GCM', iv };
		if (aad !== undefined) algorithm.additionalData = new TextEncoder().encode(aad);
		const plaintext = await cryptoApi.subtle.decrypt(algorithm, key, ciphertext);
		return new TextDecoder().decode(plaintext);
	} catch (error) {
		if (error instanceof DeviceCryptoError) throw error;
		throw new DeviceCryptoError('decryption_failed', 'Unable to decrypt data', { cause: error });
	}
};

export const isEncryptedEnvelope = (value: unknown): value is EncryptedEnvelope => {
	if (!value || typeof value !== 'object') return false;
	const candidate = value as Partial<EncryptedEnvelope>;
	return (
		candidate.v === 1 &&
		typeof candidate.iv === 'string' &&
		typeof candidate.ciphertext === 'string'
	);
};

export const encryptJson = async <T>(
	key: CryptoKey,
	value: T,
	aad: string
): Promise<EncryptedEnvelope> => {
	const encrypted = await encryptText(key, JSON.stringify(value), aad);
	return { v: 1, ...encrypted };
};

export const decryptJson = async <T>(
	key: CryptoKey,
	envelope: unknown,
	aad: string
): Promise<T> => {
	if (!isEncryptedEnvelope(envelope)) {
		throw new DeviceCryptoError('invalid_envelope', 'Encrypted envelope is invalid');
	}
	const plaintext = await decryptText(key, envelope, aad);
	try {
		return JSON.parse(plaintext) as T;
	} catch (error) {
		throw new DeviceCryptoError('invalid_envelope', 'Decrypted payload is not valid JSON', {
			cause: error
		});
	}
};

// Backward-compatible face-cache helper: same key, IV, and row shape
// (`{ iv, ciphertext }`, no version field) as before the shared extraction.
export const encryptBlob = async (key: CryptoKey, base64: string): Promise<EncryptedBlob> =>
	encryptText(key, base64);
