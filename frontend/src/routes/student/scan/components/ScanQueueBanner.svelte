<script lang="ts">
	import { SCAN_ERROR_MESSAGES } from '$lib/features/liveness/errors';
	import type { QueuedScan } from '$lib/features/sync/service';

	// Offline-outbox status for the scan page: the pending banner and the
	// terminal-rejection card. Purely presentational — the page owns the
	// controller and decides when to flush/retry/discard.

	interface ScanQueueBannerProps {
		offline: boolean;
		pendingCount: number;
		rejectedItems: QueuedScan[];
		flushing: boolean;
		mockMode: boolean;
		onFlush: () => void;
		onRetry: (id: string) => void;
		onDiscard: (id: string) => void;
	}

	let {
		offline,
		pendingCount,
		rejectedItems,
		flushing,
		mockMode,
		onFlush,
		onRetry,
		onDiscard,
	}: ScanQueueBannerProps = $props();

	const rejectedMessage = (code: string | null): string =>
		(code && SCAN_ERROR_MESSAGES[code]) || 'The attendance scan was rejected.';
</script>

{#if offline || pendingCount > 0}
	<div class="offline-banner">
		{#if mockMode && pendingCount > 0}
			Mock mode · {pendingCount} queued (sync disabled without a backend).
		{:else if offline}
			You are offline · Records will sync when connected.
		{:else}
			Back online · Syncing queued records.
		{/if}
		{#if pendingCount > 0}
			<span class="offline-count">{pendingCount} pending</span>
		{/if}
		{#if !offline && pendingCount > 0 && !mockMode}
			<button class="banner-retry" onclick={onFlush} disabled={flushing}>
				{flushing ? 'Syncing…' : 'Retry now'}
			</button>
		{/if}
	</div>
{/if}

{#if rejectedItems.length > 0}
	<div class="rejected-card" role="status">
		{#each rejectedItems as item (item.id)}
			<p class="rejected-row">
				<span>{item.payload.sessionCode} · {rejectedMessage(item.lastError)}</span>
				<span class="rejected-actions">
					<button class="banner-retry" onclick={() => onRetry(item.id)}>Retry</button>
					<button class="banner-retry" onclick={() => onDiscard(item.id)}>Discard</button>
				</span>
			</p>
		{/each}
	</div>
{/if}

<style>
	.offline-banner {
		background: var(--warning-bg);
		border: 1px solid var(--warning-bg);
		border-radius: 8px;
		padding: 0.625rem 1rem;
		margin-bottom: 1rem;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		color: var(--warning-text);
		font-size: 0.875rem;
	}

	.offline-count {
		margin-left: auto;
		font-weight: 700;
	}

	.banner-retry {
		background: var(--bg-card);
		border: 1px solid var(--warning-bg);
		border-radius: 6px;
		padding: 0.25rem 0.625rem;
		font-family: inherit;
		font-size: 0.8125rem;
		font-weight: 600;
		color: var(--warning-text);
		cursor: pointer;
	}

	.banner-retry:disabled {
		opacity: 0.6;
		cursor: wait;
	}

	.rejected-card {
		background: var(--danger-bg);
		border: 1px solid var(--danger-bg);
		border-radius: 8px;
		padding: 0.625rem 1rem;
		margin-bottom: 1rem;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.rejected-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		margin: 0;
		color: var(--danger-strong);
		font-size: 0.875rem;
	}

	.rejected-actions {
		display: flex;
		gap: 0.375rem;
		flex-shrink: 0;
	}

	.rejected-actions .banner-retry {
		border-color: var(--danger-bg);
		color: var(--danger-strong);
	}
</style>
