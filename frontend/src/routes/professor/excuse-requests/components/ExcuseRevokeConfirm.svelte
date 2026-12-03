<script lang="ts">
	import { describeError } from '$lib/shared/utils/errors';
	import { revokeExcuse } from '$lib/features/excuse/service';
	import type { ExcuseRequest } from '$lib/shared/types/excuse';

	// Inline revoke confirmation inside the excuse detail dialog. Mounted
	// only while the detail modal is in revoke mode, so cancelling unmounts
	// the panel and returns to the detail view.

	interface Props {
		row: ExcuseRequest;
		busy: boolean;
		onupdated: (updated: ExcuseRequest, message: string) => void;
		oncancel: () => void;
	}

	let { row, busy = $bindable(false), onupdated, oncancel }: Props = $props();

	let error = $state<string | null>(null);

	const doRevoke = async () => {
		if (busy) return;
		busy = true;
		error = null;
		try {
			const result = await revokeExcuse(row);
			const updated: ExcuseRequest = { ...row, status: 'rejected' };
			const message =
				result.revertedTo !== null
					? `Excuse #${row.id} revoked — record reverted to ${result.revertedTo}.`
					: `Excuse #${row.id} revoked.`;
			// Clear the shared busy flag before the parent unmounts this
			// panel; a post-unmount write would leave the close guard stuck.
			busy = false;
			onupdated(updated, message);
		} catch (e) {
			error = describeError(e, 'Revoke failed.');
			busy = false;
		}
	};
</script>

<p class="modal-sub">
	Revoke this excuse? The attendance record reverts to its original status. This cannot be undone
	from here.
</p>
{#if error}
	<p class="error">{error}</p>
{/if}
<div class="modal-actions">
	<button class="btn btn-ghost" type="button" disabled={busy} onclick={oncancel}>
		Cancel
	</button>
	<button class="btn btn-danger" type="button" disabled={busy} onclick={() => void doRevoke()}>
		{busy ? 'Revoking…' : 'Revoke excuse'}
	</button>
</div>

<style>
	.modal-sub {
		margin: 0 0 1rem;
		font-size: 0.875rem;
		color: var(--text-muted);
	}

	.error {
		margin: 0.75rem 0 0;
		color: var(--danger-strong);
		font-weight: 600;
		font-size: 0.875rem;
	}

	.modal-actions {
		display: flex;
		gap: 0.75rem;
		justify-content: flex-end;
		margin-top: 1rem;
		flex-wrap: wrap;
	}
</style>
