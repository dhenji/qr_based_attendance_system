// features/sync/outbox.svelte.ts
// Reactive controller for the scan page's offline-outbox UI.
//
// This is a UI wrapper, not a second queue: every read/write goes through the
// existing IndexedDB outbox in `service.ts`. The controller owns the page-local
// pending/rejected counters, the drain guard, and the retry timer so the scan
// route only has to call refresh/flush from its lifecycle hooks.

import {
	flushQueue,
	queue,
	registerOutboxSync,
	retryDelayMs,
	type QueuedScan,
} from '$lib/features/sync/service';

export interface OutboxController {
	readonly pendingCount: number;
	readonly rejectedItems: QueuedScan[];
	readonly flushing: boolean;
	refresh(): Promise<void>;
	flushNow(): Promise<void>;
	retryRejected(id: string): Promise<void>;
	discardRejected(id: string): Promise<void>;
	ensureBackgroundSync(): Promise<void>;
	dispose(): void;
}

export function createOutboxController(): OutboxController {
	let pendingCount = $state(0);
	let rejectedItems = $state<QueuedScan[]>([]);
	let flushing = $state(false);
	let retryTimerId: ReturnType<typeof setTimeout> | null = null;
	// A drain already in flight when the page unmounts must not schedule its
	// backoff timer after `dispose()` has cleared the current one — otherwise
	// a failed drain keeps retrying in the background forever.
	let disposed = false;

	const clearRetryTimer = () => {
		if (retryTimerId) clearTimeout(retryTimerId);
		retryTimerId = null;
	};

	const refresh = async (): Promise<void> => {
		try {
			pendingCount = await queue.getPendingCount();
			rejectedItems = await queue.getRejected();
		} catch {
			pendingCount = 0;
			rejectedItems = [];
		}
	};

	const flushNow = async (): Promise<void> => {
		if (disposed || flushing) return;
		flushing = true;
		try {
			const result = await flushQueue();
			if (disposed) return;
			await refresh();
			if (result.failed > 0) {
				const pending = await queue.getPending().catch(() => []);
				const worst = pending.reduce((max, item) => Math.max(max, item.attempts), 0);
				clearRetryTimer();
				retryTimerId = setTimeout(() => void flushNow(), retryDelayMs(worst));
			}
		} finally {
			flushing = false;
		}
	};

	const retryRejected = async (id: string): Promise<void> => {
		await queue.updateStatus(id, 'pending').catch(() => undefined);
		await flushNow();
	};

	const discardRejected = async (id: string): Promise<void> => {
		await queue.remove(id).catch(() => undefined);
		await refresh();
	};

	const ensureBackgroundSync = async (): Promise<void> => {
		if (pendingCount > 0) {
			await registerOutboxSync().catch(() => undefined);
		}
	};

	const dispose = (): void => {
		disposed = true;
		clearRetryTimer();
	};

	return {
		get pendingCount() {
			return pendingCount;
		},
		get rejectedItems() {
			return rejectedItems;
		},
		get flushing() {
			return flushing;
		},
		refresh,
		flushNow,
		retryRejected,
		discardRejected,
		ensureBackgroundSync,
		dispose,
	};
}
