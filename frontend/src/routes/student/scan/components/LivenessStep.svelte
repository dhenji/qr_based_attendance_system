<script lang="ts">
	import FaceScanner from '$lib/features/liveness/components/FaceScanner.svelte';
	import type { LivenessEvidence } from '$lib/shared/types';

	// Liveness step: hosts FaceScanner and the explanatory copy. The page
	// owns submission; this component only forwards the completed evidence.

	interface Props {
		livenessActive: boolean;
		submitting: boolean;
		onComplete: (evidence: LivenessEvidence) => void;
		onBack: () => void;
	}

	let { livenessActive, submitting, onComplete, onBack }: Props = $props();
</script>

<div class="page">
	<div class="page-header">
		<button class="back-btn" onclick={onBack} disabled={submitting}>
			← <span>Back</span>
		</button>
		<h1>Face Liveness</h1>
	</div>

	<section class="card">
		<h2 class="section-title">Complete Liveness Check</h2>
		<div class="viewport">
			<FaceScanner active={livenessActive} onComplete={onComplete} />
		</div>
		<p class="footnote">
			Phase 2: blink once for face liveness — then the head-tilt check starts automatically
			(left, center, right, center). Your result is submitted to the attendance service for
			verification. The face-match score sent with your scan is a provisional client value
			while server-side matching lands — what is verified today is your liveness evidence.
		</p>
		{#if submitting}
			<p class="footnote">Submitting attendance…</p>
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

	.viewport {
		width: 100%;
		aspect-ratio: 4 / 3;
		background: #0f172a;
		border-radius: 12px;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		position: relative;
		overflow: hidden;
		border: 2px dashed var(--border);
	}

	.footnote {
		color: var(--text-muted);
		font-size: 0.8125rem;
		margin-top: 1rem;
		margin-bottom: 0;
	}
</style>
