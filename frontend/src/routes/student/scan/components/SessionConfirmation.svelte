<script lang="ts">
	import type { SessionVerification } from '$lib/features/liveness/service';
	import { formatLocalDateTime } from '$lib/shared/utils/format';

	// Session confirmation: the verified session ticket, attempt budget,
	// classroom map, and the Confirm/Cancel gate before GPS + liveness.

	interface Props {
		session: SessionVerification | null;
		verifying: boolean;
		checkingId: boolean;
		attemptLimit: number | null;
		attemptsRemaining: number | null;
		idNumber: string;
		retakeMode: boolean;
		scanError: string | null;
		onConfirm: () => void;
		onBack: () => void;
	}

	let {
		session,
		verifying,
		checkingId,
		attemptLimit,
		attemptsRemaining,
		idNumber,
		retakeMode,
		scanError,
		onConfirm,
		onBack
	}: Props = $props();
</script>

<div class="page">
	<div class="page-header">
		<button class="back-btn" onclick={onBack} disabled={verifying}>
			← <span>Back</span>
		</button>
		<h1>Session Confirmation</h1>
	</div>

	{#if verifying}
		<section class="card">
			<p class="footnote">Verifying session…</p>
		</section>
	{:else if !session}
		<section class="card">
			<p class="error" role="alert">Session information is unavailable. Go back and try again.</p>
		</section>
	{:else}
		<section class="card">
			<h2 class="section-title">Session details</h2>
			<div class="ticket-lines">
				<p class="ticket-line">
					<span class="ticket-label">Course</span>
					<span class="ticket-value">
						<span class="mono-data">{session.courseCode}</span>
						{session.courseName}
					</span>
				</p>
				<p class="ticket-line">
					<span class="ticket-label">Session type</span>
					<span class="ticket-value">{session.sessionType ?? '—'}</span>
				</p>
				<p class="ticket-line">
					<span class="ticket-label">Start time</span>
					<span class="ticket-value mono-data"
						>{session.scheduledStartTime
							? formatLocalDateTime(session.scheduledStartTime)
							: '—'}</span
					>
				</p>
				<p class="ticket-line">
					<span class="ticket-label">Session ends</span>
					<span class="ticket-value mono-data">{formatLocalDateTime(session.expiresAt)}</span>
				</p>
				<p class="ticket-line">
					<span class="ticket-label">Attempts remaining</span>
					<span class="ticket-value">
						{#if attemptLimit !== null && attemptLimit > 0}
							{attemptsRemaining ?? '—'} of {attemptLimit}
						{:else}
							Unlimited
						{/if}
					</span>
				</p>
				<p class="ticket-line">
					<span class="ticket-label">Class ends</span>
					<span class="ticket-value mono-data"
						>{session.scheduledEndTime ? formatLocalDateTime(session.scheduledEndTime) : '—'}</span
					>
				</p>
				<p class="ticket-line">
					<span class="ticket-label">Location</span>
					<span class="ticket-value">
						{#if session.isRemote}
							Remote / online session
						{:else if session.classroomName}
							{session.classroomName}
						{:else if session.geofence.lat !== null && session.geofence.lng !== null}
							Classroom coordinates available
						{:else}
							No classroom location
						{/if}
					</span>
				</p>
				<p class="ticket-line">
					<span class="ticket-label">Student ID</span>
					<span class="ticket-value mono-data">{idNumber || '—'}</span>
				</p>
				{#if !session.isRemote && session.geofence.lat !== null && session.geofence.lng !== null}
					<p class="ticket-line">
						<span class="ticket-label">Map</span>
						<span class="ticket-value">
							<a
								href={`https://www.openstreetmap.org/?mlat=${session.geofence.lat}&mlon=${session.geofence.lng}#map=17/${session.geofence.lat}/${session.geofence.lng}`}
								target="_blank"
								rel="noopener noreferrer"
							>
								View on map
							</a>
						</span>
					</p>
					<div class="map-preview">
						<iframe
							title="Classroom location"
							src={`https://www.openstreetmap.org/export/embed.html?bbox=${session.geofence.lng - 0.005},${session.geofence.lat - 0.005},${session.geofence.lng + 0.005},${session.geofence.lat + 0.005}&layer=mapnik&marker=${session.geofence.lat},${session.geofence.lng}`}
							loading="lazy"
						></iframe>
					</div>
				{/if}
			</div>

			<div class="camera-actions" style="margin-top: 1.25rem;">
				<button class="btn-secondary" disabled={checkingId || !idNumber} onclick={onConfirm}>
					{checkingId ? 'Checking…' : 'Confirm'}
				</button>
				<button class="btn-secondary" onclick={onBack} disabled={verifying}>Cancel</button>
			</div>

			{#if retakeMode}
				<p class="info" role="status">Retaking attendance for a previously rejected submission.</p>
			{/if}
			{#if scanError}
				<p class="error" role="alert">{scanError}</p>
			{/if}
			{#if !idNumber}
				<p class="footnote">Your student ID is not available. Please complete your profile.</p>
			{/if}
		</section>
	{/if}
</div>

<style>
	.page {
		max-width: 700px;
		margin: 0 auto;
		width: 100%;
	}

	.page-header {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		margin-bottom: 1.5rem;
	}

	.back-btn {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		background: none;
		border: none;
		cursor: pointer;
		color: var(--accent);
		font-weight: 600;
		font-size: 0.875rem;
		font-family: inherit;
		padding: 0;
	}

	.back-btn:hover {
		text-decoration: underline;
	}

	h1 {
		font-family: 'DM Sans', system-ui, sans-serif;
		font-size: 1.375rem;
		font-weight: 700;
		color: var(--brand);
		margin: 0;
	}

	.card {
		background: var(--bg-card);
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 1.25rem;
		margin-bottom: 1.25rem;
		box-shadow: var(--shadow-sm);
	}

	.section-title {
		font-family: 'DM Sans', system-ui, sans-serif;
		font-size: 1.0625rem;
		font-weight: 700;
		color: var(--text);
		margin: 0 0 1rem;
	}

	/* Intentional scan-action size: the shared variants supply the colors. */
	.btn-secondary {
		padding: 0.625rem 1.125rem;
		font-size: 0.9375rem;
	}

	.btn-secondary:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.camera-actions {
		display: flex;
		gap: 0.75rem;
		margin-top: 1rem;
	}

	.camera-actions > button {
		flex: 1;
		min-width: 0;
	}

	.footnote {
		color: var(--text-muted);
		font-size: 0.8125rem;
		margin-top: 1rem;
		margin-bottom: 0;
	}

	.error {
		color: var(--danger-strong, var(--danger));
		background: var(--danger-bg);
		border: 1px solid var(--danger);
		border-radius: 8px;
		padding: 0.625rem 1rem;
		margin: 0.75rem 0 0;
		font-size: 0.875rem;
		line-height: 1.4;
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

	.map-preview {
		width: 100%;
		aspect-ratio: 16 / 9;
		margin-top: 0.75rem;
		border-radius: 8px;
		overflow: hidden;
		border: 1px solid var(--border);
	}

	.map-preview iframe {
		width: 100%;
		height: 100%;
		border: 0;
	}

	@media (max-width: 480px) {
		.camera-actions {
			flex-direction: column;
		}
	}
</style>
