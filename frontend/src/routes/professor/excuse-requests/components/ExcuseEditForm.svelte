<script lang="ts">
	import { describeError } from '$lib/shared/utils/errors';
	import { editExcuse, EXCUSE_REASON_MIN_LENGTH } from '$lib/features/excuse/service';
	import type { ExcuseRequest } from '$lib/shared/types/excuse';

	// Inline edit panel inside the excuse detail dialog. Mounted only while
	// the detail modal is in edit mode, so the fields start from the current
	// row and a cancel simply unmounts.

	interface Props {
		row: ExcuseRequest;
		busy: boolean;
		onsaved: (updated: ExcuseRequest, message: string) => void;
		oncancel: () => void;
	}

	let { row, busy = $bindable(false), onsaved, oncancel }: Props = $props();

	// The parent mounts this panel only when edit mode opens, so the initial
	// row is the right starting draft; later row updates come from this form.
	// svelte-ignore state_referenced_locally
	let reason = $state(row.reason);
	// svelte-ignore state_referenced_locally
	let notes = $state(row.reviewNotes ?? '');
	let error = $state<string | null>(null);

	const doSave = async () => {
		if (busy) return;
		busy = true;
		error = null;
		try {
			const updated = await editExcuse(row, {
				reason,
				reviewNotes: notes
			});
			// Clear the shared busy flag before the parent unmounts this
			// panel; a post-unmount write would leave the close guard stuck.
			busy = false;
			onsaved(updated, `Excuse #${updated.id} updated.`);
		} catch (e) {
			error = describeError(e, 'Edit failed.');
			busy = false;
		}
	};
</script>

<label class="form-label" for="edit-reason">Reason (min {EXCUSE_REASON_MIN_LENGTH} chars)</label>
<textarea id="edit-reason" class="form-input area" rows={3} bind:value={reason}></textarea>
<label class="form-label" for="edit-notes">Review notes</label>
<textarea
	id="edit-notes"
	class="form-input area"
	rows={2}
	placeholder="Optional context for the change…"
	bind:value={notes}
></textarea>
{#if error}
	<p class="error">{error}</p>
{/if}
<div class="modal-actions">
	<button class="btn btn-ghost" type="button" disabled={busy} onclick={oncancel}>
		Cancel
	</button>
	<button
		class="btn btn-primary"
		type="button"
		aria-busy={busy}
		disabled={busy}
		onclick={() => void doSave()}
	>
		{busy ? 'Saving…' : 'Save'}
	</button>
</div>

<style>
	.form-label {
		font-size: 0.8125rem;
		font-weight: 600;
		letter-spacing: 0.02em;
		color: var(--text-secondary);
	}

	.area {
		width: 100%;
		resize: vertical;
		margin-top: 0.5rem;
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
