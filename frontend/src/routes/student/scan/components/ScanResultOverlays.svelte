<script lang="ts">
	import { trapFocus } from '$lib/shared/actions/focusTrap';
	import type { SessionVerification } from '$lib/features/liveness/service';
	import { formatLocalDateTime } from '$lib/shared/utils/format';

	// Terminal scan overlays: success receipt, offline-queued receipt, and
	// failure. Presentational only — the page owns timers, navigation, and
	// the single window-level Escape handler.

	interface Props {
		showSuccess: boolean;
		showQueued: boolean;
		showFailure: boolean;
		studentName: string;
		session: SessionVerification | null;
		resultStatus: 'present' | 'late';
		scannedAt: string;
		countdown: number;
		queuedCode: string;
		rejectionReason: string;
		attemptLimitReached: boolean;
		alreadyScannedStop: boolean;
		precheckFailed: boolean;
		onDismissSuccess: () => void;
		onStayOnSuccess: () => void;
		onBackToEntry: () => void;
		onGoToDashboard: () => void;
		onViewHistory: () => void;
		onDismissAlreadyScanned: () => void;
		onRetryPrecheck: () => void;
		onRetryLiveness: () => void;
	}

	let {
		showSuccess,
		showQueued,
		showFailure,
		studentName,
		session,
		resultStatus,
		scannedAt,
		countdown,
		queuedCode,
		rejectionReason,
		attemptLimitReached,
		alreadyScannedStop,
		precheckFailed,
		onDismissSuccess,
		onStayOnSuccess,
		onBackToEntry,
		onGoToDashboard,
		onViewHistory,
		onDismissAlreadyScanned,
		onRetryPrecheck,
		onRetryLiveness
	}: Props = $props();
</script>

<!-- Success Overlay -->
{#if showSuccess}
	<div class="overlay">
		<div
			class="result ticket"
			role="alertdialog"
			aria-modal="true"
			aria-labelledby="scan-success-title"
			tabindex="-1"
			use:trapFocus
		>
			<div class="ticket-main">
				<p class="ticket-eyebrow">Attendly · Check-in record</p>
				<span class="stamp" class:stamp-late={resultStatus === 'late'}>
					{resultStatus === 'late' ? 'Late' : 'Present'}
				</span>
				<h3 id="scan-success-title" class="result-title">
					Attendance {resultStatus === 'late' ? 'Recorded Late' : 'Recorded!'}
				</h3>
				<div class="ticket-lines">
					<p class="ticket-line">
						<span class="ticket-label">Student</span>
						<span class="ticket-value">{studentName}</span>
					</p>
					<p class="ticket-line">
						<span class="ticket-label">Course</span>
						<span class="ticket-value">
							<span class="mono-data">{session?.courseCode ?? 'Session'}</span>
							{session?.courseName ?? ''}
						</span>
					</p>
					{#if scannedAt}
						<p class="ticket-line">
							<span class="ticket-label">Recorded</span>
							<span class="ticket-value mono-data">{formatLocalDateTime(scannedAt)}</span>
						</p>
					{/if}
				</div>
				<p class="verified">Liveness evidence accepted</p>
				<p class="verify-note">Face match provisional — liveness verified</p>
			</div>
			<div class="ticket-foot">
				<p class="auto-dismiss">
					{#if countdown > 0}
						Auto-dismissing in <span class="mono-data">{countdown}s</span>…
					{:else}
						Auto-dismiss paused — receipt stays open.
					{/if}
				</p>
				<div class="result-actions">
					<button class="btn-primary try-again" onclick={onDismissSuccess}>Done</button>
					{#if countdown > 0}
						<button class="btn-secondary try-again" onclick={onStayOnSuccess}>Stay</button>
					{/if}
				</div>
			</div>
		</div>
	</div>
{/if}

<!-- Queued Overlay -->
{#if showQueued}
	<div class="overlay">
		<div
			class="result"
			role="alertdialog"
			aria-modal="true"
			aria-labelledby="scan-queued-title"
			tabindex="-1"
			use:trapFocus
		>
			<h3 id="scan-queued-title" class="result-title">Evidence saved</h3>
			<p class="result-line">{studentName}</p>
			<p class="result-line">
				<span class="mono-data">{session?.courseCode ?? queuedCode}</span>
				{session?.courseName ? ` — ${session.courseName}` : ''}
			</p>
			<p class="reject-desc">You are offline. The scan will verify automatically after sync.</p>
			<button class="btn-primary try-again" onclick={onBackToEntry}>Done</button>
		</div>
	</div>
{/if}

<!-- Failure Overlay -->
{#if showFailure}
	<div class="overlay">
		<div
			class="result"
			role="alertdialog"
			aria-modal="true"
			aria-labelledby="scan-failure-title"
			tabindex="-1"
			use:trapFocus
		>
			<h3 id="scan-failure-title" class="result-title">Attendance Rejected</h3>
			<div class="reject-reason">{rejectionReason || 'The scan could not be accepted'}</div>
			{#if attemptLimitReached}
				<button class="btn-primary try-again" onclick={onGoToDashboard}>Go to Dashboard</button>
			{:else if alreadyScannedStop}
				<button class="btn-primary try-again" onclick={onViewHistory}>View History</button>
				<button class="btn-primary try-again" onclick={onDismissAlreadyScanned}>Back</button>
			{:else if precheckFailed}
				<button class="btn-primary try-again" onclick={onRetryPrecheck}>Try Again</button>
			{:else}
				<button class="btn-primary try-again" onclick={onRetryLiveness}>Try Again</button>
			{/if}
		</div>
	</div>
{/if}

<style>
	.overlay {
		position: fixed;
		inset: 0;
		background: rgba(0, 0, 0, 0.5);
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 200;
		padding: 1rem;
	}

	/* Receipt card shared by the success/queued/failure overlays. Previously
	 * this was unstyled text (inheriting white --on-brand) floating over the
	 * dimmed page; each overlay now gets a real card surface. */
	.result {
		text-align: center;
		color: var(--text);
		background: var(--bg-card);
		border: 1px solid var(--border);
		border-radius: 12px;
		box-shadow: var(--shadow-lg);
		max-width: 380px;
		width: 100%;
		overflow: hidden;
		padding: 1.5rem;
	}

	/* The ticket rebuilds its own ruled sections, so the card's generic
	 * padding drops to zero — header, body, and foot span edge to edge. */
	.result.ticket {
		padding: 0;
	}

	.result-title {
		font-size: 1.125rem;
		font-weight: 700;
		color: var(--text);
		margin: 0 0 0.75rem;
	}

	.result-line {
		color: var(--text-secondary);
		margin: 0 0 0.25rem;
	}

	.verified {
		color: var(--success);
		font-weight: 600;
		font-size: 0.875rem;
		margin: 1rem 0 0;
	}

	.verify-note {
		color: var(--text-muted);
		font-size: 0.8125rem;
		margin: 0.25rem 0 0;
	}

	.auto-dismiss {
		color: var(--text-muted);
		font-size: 0.8125rem;
		margin: 0;
	}

	.reject-reason {
		background: var(--danger-bg);
		border-radius: 8px;
		padding: 0.75rem 1rem;
		margin-bottom: 1rem;
		font-size: 0.875rem;
		color: var(--danger);
	}

	.reject-desc {
		color: var(--text-secondary);
		font-size: 0.875rem;
		margin-bottom: 1.5rem;
	}

	.try-again {
		max-width: 200px;
		margin: 0 auto;
		display: block;
	}

	.result-actions {
		display: flex;
		gap: 0.75rem;
		justify-content: center;
		flex-wrap: wrap;
		margin-top: 1rem;
	}

	.result-actions .try-again {
		margin: 0;
	}

	/* --- Check-in receipt (success overlay only) -------------------------- */
	/* The one showpiece: brand header, a status stamp, mono machine facts,
	 * then a dashed tear into the action strip. Same data the old receipt
	 * read; only the presentation changed, a11y contract untouched. */
	.ticket-main {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.75rem;
		padding: 1.5rem 1.5rem 1.25rem;
	}

	.ticket-eyebrow {
		align-self: stretch;
		font-family: var(--font-data);
		font-size: 0.6875rem;
		font-weight: 500;
		letter-spacing: 0.22em;
		text-transform: uppercase;
		color: var(--text-muted);
	}

	.stamp {
		font-family: var(--font-data);
		font-size: 1.375rem;
		font-weight: 700;
		letter-spacing: 0.18em;
		text-transform: uppercase;
		color: var(--success);
		border: 2.5px solid currentColor;
		border-radius: 10px;
		padding: 0.5rem 1.25rem 0.4375rem;
		transform: rotate(-4deg);
		animation: stamp-in 240ms cubic-bezier(0.34, 1.4, 0.44, 1) both;
	}

	.stamp-late {
		color: var(--warning-text);
	}

	@keyframes stamp-in {
		from {
			opacity: 0;
			transform: rotate(-4deg) scale(1.6);
		}
		to {
			opacity: 1;
			transform: rotate(-4deg) scale(1);
		}
	}

	.ticket .result-title {
		margin: 0 0 0.25rem;
	}

	.ticket-lines {
		display: grid;
		gap: 0.375rem;
		width: 100%;
		margin: 0;
	}

	.ticket-line {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 1rem;
		margin: 0;
		font-size: 0.9375rem;
	}

	.ticket-label {
		flex: none;
		color: var(--text-muted);
		font-size: 0.8125rem;
	}

	.ticket-value {
		text-align: right;
		font-weight: 600;
		color: var(--text);
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.ticket-foot {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.625rem;
		padding: 0.875rem 1.5rem 1.25rem;
		background: var(--bg-muted);
		border-top: 2px dashed var(--border-strong);
	}

	/* Intentional scan-action size: the shared variant supplies the colors. */
	.btn-primary {
		padding: 0.625rem 1.125rem;
		font-size: 0.9375rem;
		box-shadow: 0 4px 14px rgba(30, 58, 95, 0.28);
	}

	/* Intentional lift variant; the shared .btn-primary supplies the colors. */
	.btn-primary:hover:not(:disabled) {
		transform: translateY(-1px);
	}

	.btn-primary:disabled {
		opacity: 0.55;
		cursor: not-allowed;
		box-shadow: none;
		transform: none;
	}

	@media (prefers-reduced-motion: reduce) {
		.stamp {
			animation: none;
		}
	}
</style>
