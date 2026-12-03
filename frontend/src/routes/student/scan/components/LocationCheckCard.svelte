<script lang="ts">
	import type { SessionVerification } from '$lib/features/liveness/service';
	import { isWithinGeofenceWithUncertainty } from '$lib/shared/utils/geo';

	// Location step: permission state, the acquired fix, distance/radius
	// messaging, and the Retry/Cancel/Continue gate. `locationAccepted` is
	// computed by the page so Retry visibility and Continue can never drift.

	type GpsStatus = 'locating' | 'high' | 'moderate' | 'low' | 'unavailable' | 'permission';
	type GpsPermissionStatus = 'granted' | 'denied' | 'prompt' | 'unsupported';

	interface Props {
		session: SessionVerification | null;
		gpsPermissionStatus: GpsPermissionStatus;
		locatingGps: boolean;
		gpsStatus: GpsStatus;
		gpsError: string | null;
		gpsFix: { lat: number; lng: number; accuracy: number } | null;
		gpsDistanceMeters: number | null;
		locationAccepted: boolean;
		scanError: string | null;
		submitting: boolean;
		onBack: () => void;
		onCancel: () => void;
		onRetry: () => void;
		onContinue: () => void;
	}

	let {
		session,
		gpsPermissionStatus,
		locatingGps,
		gpsStatus,
		gpsError,
		gpsFix,
		gpsDistanceMeters,
		locationAccepted,
		scanError,
		submitting,
		onBack,
		onCancel,
		onRetry,
		onContinue
	}: Props = $props();
</script>

<div class="page">
	<div class="page-header">
		<button class="back-btn" onclick={onBack} disabled={submitting}>
			← <span>Back</span>
		</button>
		<h1>Location Check</h1>
	</div>
	<section class="card">
		<h2 class="section-title">Location Check</h2>
		{#if gpsPermissionStatus === 'prompt'}
			<p class="footnote" role="status">
				Your browser will ask for location permission. Allow it to verify your attendance.
			</p>
		{:else if gpsPermissionStatus === 'denied'}
			<p class="error" role="alert">
				Location permission is blocked. Enable it in your browser settings, then retry.
			</p>
		{/if}
		{#if locatingGps}
			<p class="footnote">Acquiring your location…</p>
		{:else if gpsStatus === 'permission'}
			<p class="error" role="alert">{gpsError ?? 'Location permission denied.'}</p>
		{:else if gpsStatus === 'unavailable'}
			<p class="error" role="alert">{gpsError ?? 'Location unavailable.'}</p>
		{:else if gpsFix}
			<p class="footnote">
				GPS accuracy: {Math.round(gpsFix.accuracy)} m
				{#if gpsDistanceMeters !== null}
					· Distance to classroom: {Math.round(gpsDistanceMeters)} m
				{/if}
				{#if session}
					· Required radius: {session.geofence.radius} m
				{/if}
			</p>
			{#if gpsStatus === 'low'}
				<p class="footnote" role="status">
					Low accuracy — you may continue, but the result may be reviewed.
				</p>
			{/if}
			{#if gpsDistanceMeters !== null && session && gpsFix && session.geofence.lat !== null && session.geofence.lng !== null && !isWithinGeofenceWithUncertainty(gpsFix.lat, gpsFix.lng, session.geofence.lat as number, session.geofence.lng as number, session.geofence.radius, gpsFix.accuracy, session.geofence.uncertaintyCapMeters)}
				<p class="error" role="alert">You appear to be outside the attendance geofence.</p>
			{:else if gpsDistanceMeters !== null && session && gpsFix && session.geofence.lat !== null && session.geofence.lng !== null && gpsDistanceMeters > session.geofence.radius}
				<p class="footnote" role="status">Within review band — your result may be reviewed.</p>
			{:else if gpsDistanceMeters !== null}
				<p class="footnote" role="status">Within the attendance geofence.</p>
			{/if}
		{/if}
		<div class="camera-actions" style="margin-top: 1.25rem;">
			{#if locatingGps}
				<button class="btn-secondary" onclick={onCancel}>Cancel</button>
			{/if}
			{#if !locationAccepted}
				<button class="btn-secondary" disabled={locatingGps} onclick={onRetry}>
					{locatingGps ? 'Locating…' : 'Retry Location'}
				</button>
			{/if}
			<button class="btn-primary" disabled={!locationAccepted} onclick={onContinue}>
				Continue
			</button>
		</div>
		{#if scanError}
			<p class="error" role="alert">{scanError}</p>
		{/if}
	</section>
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
	.btn-primary,
	.btn-secondary {
		padding: 0.625rem 1.125rem;
		font-size: 0.9375rem;
	}

	.btn-primary {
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

	@media (max-width: 480px) {
		.camera-actions {
			flex-direction: column;
		}
	}
</style>
