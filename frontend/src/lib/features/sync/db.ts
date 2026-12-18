// features/sync/db.ts
// Shared IndexedDB plumbing for the offline queue, cached sessions, face
// cache, and device encryption keys.
//
// No schema change is needed for queue encryption: the `attendance_queue`
// keyPath stays `id`, while each row's `payload` switches to an encrypted
// envelope (see `queueCrypto.ts`). The key store keeps its historical
// `face_keys` name and keyPath `id` so existing device keys remain readable.

export const DB_NAME = 'attendly';
export const DB_VERSION = 2;
export const QUEUE_STORE = 'attendance_queue';
export const SESSION_STORE = 'session_cache';
export const FACE_STORE = 'face_embeddings';
export const KEY_STORE = 'face_keys';

export const openAppDb = (): Promise<IDBDatabase> =>
	new Promise((resolve, reject) => {
		if (typeof indexedDB === 'undefined') {
			reject(new Error('IndexedDB is unavailable'));
			return;
		}
		const request = indexedDB.open(DB_NAME, DB_VERSION);
		request.onupgradeneeded = () => {
			const db = request.result;
			if (!db.objectStoreNames.contains(QUEUE_STORE)) {
				const store = db.createObjectStore(QUEUE_STORE, { keyPath: 'id' });
				store.createIndex('status', 'status');
			}
			if (!db.objectStoreNames.contains(SESSION_STORE)) {
				db.createObjectStore(SESSION_STORE, { keyPath: 'session_id' });
			}
			// v2: face-embedding cache (keyPath 'student') + device keys
			// (keyPath 'id'). Existing v1 stores carry over untouched.
			if (!db.objectStoreNames.contains(FACE_STORE)) {
				db.createObjectStore(FACE_STORE, { keyPath: 'student' });
			}
			if (!db.objectStoreNames.contains(KEY_STORE)) {
				db.createObjectStore(KEY_STORE, { keyPath: 'id' });
			}
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error ?? new Error('Unable to open offline queue'));
	});

const requestToPromise = <T>(request: IDBRequest<T>): Promise<T> =>
	new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error ?? new Error('Offline queue access failed'));
	});

const withStore = async <T>(
	storeName: string,
	mode: IDBTransactionMode,
	run: (store: IDBObjectStore) => Promise<T>
): Promise<T> => {
	const db = await openAppDb();
	try {
		const transaction = db.transaction(storeName, mode);
		const result = await run(transaction.objectStore(storeName));
		await new Promise<void>((resolve, reject) => {
			transaction.oncomplete = () => resolve();
			transaction.onerror = () => reject(transaction.error ?? new Error('Offline queue write failed'));
			transaction.onabort = () => reject(transaction.error ?? new Error('Offline queue write aborted'));
		});
		return result;
	} finally {
		db.close();
	}
};

// Generic IndexedDB access against the shared database. Callers own their
// fallback when storage is unavailable — these throw.
export const idbGet = async <T>(storeName: string, key: IDBValidKey): Promise<T | undefined> =>
	withStore(storeName, 'readonly', (store) => requestToPromise(store.get(key) as IDBRequest<T | undefined>));

export const idbGetAll = async <T>(storeName: string): Promise<T[]> =>
	withStore(storeName, 'readonly', (store) => requestToPromise(store.getAll() as IDBRequest<T[]>));

export const idbPut = async (storeName: string, value: unknown): Promise<void> =>
	withStore(storeName, 'readwrite', async (store) => void requestToPromise(store.put(value)));

// Atomic insert: rejects with a ConstraintError when the key already exists.
// Used to create the single device key without racing across tabs.
export const idbAdd = async (storeName: string, value: unknown): Promise<void> =>
	withStore(storeName, 'readwrite', async (store) => void requestToPromise(store.add(value)));

export const idbDelete = async (storeName: string, key: IDBValidKey): Promise<void> =>
	withStore(storeName, 'readwrite', async (store) => void requestToPromise(store.delete(key)));
