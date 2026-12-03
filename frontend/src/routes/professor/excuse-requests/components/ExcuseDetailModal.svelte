<script lang="ts">
	import { trapFocus } from '$lib/shared/actions/focusTrap';
	import { describeError } from '$lib/shared/utils/errors';
	import { formatDate } from '$lib/shared/utils/format';
	import { originalLabel, typeLabel } from '$lib/features/excuse/labels';
	import { reviewExcuseRequest } from '$lib/features/excuse/service';
	import type { ExcuseRequest } from '$lib/shared/types/excuse';
	import ExcuseEditForm from './ExcuseEditForm.svelte';
	import ExcuseRevokeConfirm from './ExcuseRevokeConfirm.svelte';

	// Excuse detail dialog. Owns the review notes/error slot and the
	// view/edit/revoke mode switch; edit and revoke render inline so the
	// dialog keeps a single focus trap.

	interface Props {
		row: ExcuseRequest | null;
		onclose: () => void;
		onupdated: (updated: ExcuseRequest, message: string) => void;
	}

	let { row, onclose, onupdated }: Props = $props();

	type Mode = 'view' | 'edit' | 'revoke';

	let mode = $state<Mode>('view');
	let reviewNotes = $state('');
	let reviewBusy = $state(false);
	let reviewError = $state<string | null>(null);
	let editBusy = $state(false);
	let revokeBusy = $state(false);

	// Reset when a different row opens; a same-id update after a review/edit/
	// revoke must not clear the dialog or bounce the mode back to view.
	let lastRowId: number | null = null;
	$effect.pre(() => {
		if (row === null) {
			lastRowId = null;
			return;
		}
		if (lastRowId === row.id) return;
		lastRowId = row.id;
		mode = 'view';
		reviewNotes = '';
		reviewError = null;
		editBusy = false;
		revokeBusy = false;
	});

	const canModify = (r: ExcuseRequest): boolean =>
		r.status === 'approved' &&
		(r.initiatedVia === 'quick' || r.initiatedVia === 'prof_with_evidence');

	const closeDetail = () => {
		if (reviewBusy || editBusy || revokeBusy) return;
		mode = 'view';
		reviewNotes = '';
		reviewError = null;
		onclose();
	};

	const doReview = async (decision: 'approved' | 'rejected') => {
		if (!row || reviewBusy) return;
		reviewBusy = true;
		reviewError = null;
		try {
			const updated = await reviewExcuseRequest(row.id, {
				status: decision,
				review_notes: reviewNotes || undefined
			});
			const message =
				decision === 'approved'
					? `Approved — ${updated.studentName} is now excused (was ${originalLabel(updated.originalStatus)}).`
					: `Rejected — ${updated.studentName} keeps ${originalLabel(updated.originalStatus)} status.`;
			onupdated(updated, message);
		} catch (error) {
			reviewError = describeError(error, 'Review failed.');
		} finally {
			reviewBusy = false;
		}
	};

	const handleEditSaved = (updated: ExcuseRequest, message: string) => {
		editBusy = false;
		mode = 'view';
		onupdated(updated, message);
	};

	const handleRevoked = (updated: ExcuseRequest, message: string) => {
		revokeBusy = false;
		mode = 'view';
		onupdated(updated, message);
	};
</script>

{#if row}
	<div class="overlay" role="presentation">
		<div
			class="modal excuse-modal"
			role="dialog"
			aria-modal="true"
			aria-labelledby="excuse-title"
			tabindex="-1"
			use:trapFocus={{ onEscape: closeDetail }}
		>
			<h2 id="excuse-title">Excuse #{row.id} — {row.studentName}</h2>
			<p class="modal-sub">
				{row.studentNumber} · {row.courseCode} · Session {row.sessionCode} ·
				{formatDate(row.sessionDate)}
			</p>
			<dl class="detail">
				<div>
					<dt>Type</dt>
					<dd>{typeLabel(row)} (initiated via {row.initiatedVia})</dd>
				</div>
				<div>
					<dt>Original status</dt>
					<dd>{originalLabel(row.originalStatus)} → excused on approve (D22)</dd>
				</div>
				<div>
					<dt>Reason</dt>
					<dd>{row.reason}</dd>
				</div>
				<div>
					<dt>Evidence</dt>
					<dd>
						{#if row.attachmentNames.length === 0}
							None attached
						{:else}
							<ul class="files">
								{#each row.attachmentNames as name (name)}
									<li>
										{#if /^(https?:|mock:|file:|\/)/i.test(name)}
											<a href={name} target="_blank" rel="noopener"
												>{name.split('/').pop() ?? name}</a
											>
										{:else}
											{name}
										{/if}
									</li>
								{/each}
							</ul>
						{/if}
					</dd>
				</div>
				<div>
					<dt>Status</dt>
					<dd><span class="status status-{row.status}">{row.status}</span></dd>
				</div>
				{#if row.reviewedByName}
					<div>
						<dt>Reviewed by</dt>
						<dd>
							{row.reviewedByName}
							{#if row.reviewedAt}
								· {formatDate(row.reviewedAt)}
							{/if}
						</dd>
					</div>
				{/if}
				{#if row.reviewNotes}
					<div>
						<dt>Review notes</dt>
						<dd>{row.reviewNotes}</dd>
					</div>
				{/if}
			</dl>

			{#if row.status === 'pending'}
				<label class="form-label" for="review-notes">Review notes (required to reject)</label>
				<textarea
					id="review-notes"
					class="form-input area"
					rows={3}
					placeholder="e.g. Legitimate medical reason / Insufficient evidence…"
					bind:value={reviewNotes}
				></textarea>
				{#if reviewError}
					<p class="error">{reviewError}</p>
				{/if}
				<div class="modal-actions">
					<button class="btn btn-ghost" type="button" disabled={reviewBusy} onclick={closeDetail}>
						Close
					</button>
					<button
						class="btn btn-danger"
						type="button"
						disabled={reviewBusy}
						onclick={() => void doReview('rejected')}
					>
						{reviewBusy ? 'Working…' : 'Reject'}
					</button>
					<button
						class="btn btn-primary"
						type="button"
						disabled={reviewBusy}
						onclick={() => void doReview('approved')}
					>
						{reviewBusy ? 'Working…' : 'Approve'}
					</button>
				</div>
			{:else if mode === 'edit'}
				<ExcuseEditForm
					{row}
					bind:busy={editBusy}
					onsaved={handleEditSaved}
					oncancel={() => (mode = 'view')}
				/>
			{:else if mode === 'revoke'}
				<ExcuseRevokeConfirm
					{row}
					bind:busy={revokeBusy}
					onupdated={handleRevoked}
					oncancel={() => (mode = 'view')}
				/>
			{:else if canModify(row)}
				<div class="modal-actions">
					<button class="btn btn-ghost" type="button" onclick={closeDetail}>Close</button>
					<button
						class="btn btn-secondary"
						type="button"
						onclick={() => {
							editBusy = false;
							mode = 'edit';
						}}
					>
						Edit
					</button>
					<button
						class="btn btn-danger"
						type="button"
						onclick={() => {
							revokeBusy = false;
							mode = 'revoke';
						}}
					>
						Revoke
					</button>
				</div>
			{:else}
				<div class="modal-actions">
					<button class="btn btn-ghost" type="button" onclick={closeDetail}>Close</button>
				</div>
			{/if}
		</div>
	</div>
{/if}

<style>
	.overlay {
		position: fixed;
		inset: 0;
		z-index: 100;
		background: var(--overlay);
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 1rem;
	}

	.modal {
		width: 100%;
		max-width: 560px;
		max-height: 90vh;
		overflow-y: auto;
		background: var(--bg-card);
		border-radius: 12px;
		box-shadow: var(--shadow-lg);
		padding: 1.5rem;
	}

	.modal h2 {
		margin: 0 0 0.25rem;
		font-size: 1.125rem;
		color: var(--text);
	}

	.modal-sub {
		margin: 0 0 1rem;
		font-size: 0.875rem;
		color: var(--text-muted);
	}

	.detail {
		margin: 0 0 1rem;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}

	.detail div {
		display: grid;
		grid-template-columns: 140px 1fr;
		gap: 0.75rem;
	}

	.detail dt {
		font-size: 0.8125rem;
		font-weight: 600;
		color: var(--text-muted);
	}

	.detail dd {
		margin: 0;
		font-size: 0.9375rem;
		color: var(--text);
	}

	.files {
		margin: 0;
		padding-left: 1.25rem;
	}

	.files li {
		margin-bottom: 0.25rem;
	}

	.status {
		display: inline-block;
		padding: 0.125rem 0.625rem;
		border-radius: 999px;
		font-size: 0.8125rem;
		font-weight: 600;
		text-transform: capitalize;
	}

	.status-pending {
		color: var(--warning-text);
		background: var(--warning-bg);
		border: 1px solid var(--warning-bg);
	}

	.status-approved {
		color: var(--success);
		background: var(--success-bg);
		border: 1px solid var(--success-bg);
	}

	.status-rejected {
		color: var(--danger-strong);
		background: var(--danger-bg);
		border: 1px solid var(--danger-bg);
	}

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

	@media (max-width: 640px) {
		.detail div {
			grid-template-columns: 1fr;
		}
	}
</style>
