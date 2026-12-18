// features/sync/queueCrypto.ts
// Queue-specific encrypted payload codec.
//
// The whole scan payload (session/student identifiers, GPS, liveness evidence,
// and captured face image) is serialized as JSON, encrypted with AES-256-GCM,
// and stored in a versioned envelope. The row's id and type are authenticated
// as AAD so ciphertext cannot be transplanted between queue rows.

import {
	DeviceCryptoError,
	decryptJson,
	encryptJson,
	getDeviceKey,
	isEncryptedEnvelope,
	type DeviceKeyOptions,
	type EncryptedEnvelope
} from './deviceCrypto';

export type QueueCryptoErrorCode =
	| 'queue_encryption_failed'
	| 'queue_decryption_failed'
	| 'queue_crypto_unavailable';

export class QueueCryptoError extends Error {
	readonly code: QueueCryptoErrorCode;

	constructor(code: QueueCryptoErrorCode, message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = 'QueueCryptoError';
		this.code = code;
	}
}

export type QueuedPayloadLocator = {
	id: string;
	type: string;
};

const queueAad = (row: QueuedPayloadLocator): string =>
	`attendly:queue:v1:${row.type}:${row.id}`;

const mapCryptoError = (error: unknown, mode: 'encrypt' | 'decrypt'): QueueCryptoError => {
	if (error instanceof QueueCryptoError) return error;
	if (error instanceof DeviceCryptoError) {
		if (error.code === 'crypto_unavailable' || error.code === 'key_unavailable') {
			return new QueueCryptoError(
				'queue_crypto_unavailable',
				'Secure device encryption is unavailable in this browser',
				{ cause: error }
			);
		}
		if (error.code === 'encryption_failed') {
			return new QueueCryptoError(
				'queue_encryption_failed',
				'Unable to encrypt the queued scan payload',
				{ cause: error }
			);
		}
		return new QueueCryptoError(
			'queue_decryption_failed',
			'Unable to decrypt the queued scan payload',
			{ cause: error }
		);
	}
	if (mode === 'encrypt') {
		return new QueueCryptoError(
			'queue_encryption_failed',
			'Unable to encrypt the queued scan payload',
			{ cause: error }
		);
	}
	return new QueueCryptoError(
		'queue_decryption_failed',
		'Unable to decrypt the queued scan payload',
		{ cause: error }
	);
};

export const encryptQueuedPayload = async <T>(
	row: QueuedPayloadLocator,
	payload: T,
	options: DeviceKeyOptions = {}
): Promise<EncryptedEnvelope> => {
	try {
		const key = await getDeviceKey(options);
		return await encryptJson(key, payload, queueAad(row));
	} catch (error) {
		throw mapCryptoError(error, 'encrypt');
	}
};

export const decryptQueuedPayload = async <T>(
	row: QueuedPayloadLocator,
	envelope: unknown,
	options: DeviceKeyOptions = {}
): Promise<T> => {
	try {
		const key = await getDeviceKey(options);
		return await decryptJson<T>(key, envelope, queueAad(row));
	} catch (error) {
		throw mapCryptoError(error, 'decrypt');
	}
};

export const isQueuedPayloadEnvelope = (value: unknown): value is EncryptedEnvelope =>
	isEncryptedEnvelope(value);

// Detects malformed/unsupported envelopes so they are treated as a
// decryption failure rather than a legacy plaintext payload.
export const looksLikeEncryptedPayload = (value: unknown): boolean => {
	if (!value || typeof value !== 'object') return false;
	const candidate = value as Record<string, unknown>;
	return 'v' in candidate || 'iv' in candidate || 'ciphertext' in candidate;
};
