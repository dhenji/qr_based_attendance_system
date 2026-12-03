<script lang="ts">
	import { trapFocus } from '$lib/shared/actions/focusTrap';

	// Camera permission prompt shown before the QR camera starts. Escape is
	// owned by the page's single window-level handler; trapFocus only keeps
	// Tab inside the dialog.

	interface Props {
		open: boolean;
		onAllow: () => void;
		onDecline: () => void;
	}

	let { open, onAllow, onDecline }: Props = $props();
</script>

{#if open}
	<div class="overlay">
		<div
			class="modal"
			role="dialog"
			aria-modal="true"
			aria-labelledby="scan-permission-title"
			tabindex="-1"
			use:trapFocus
		>
			<h3 id="scan-permission-title" class="modal-title">Allow Access</h3>
			<p class="modal-desc">Camera is needed for QR scanning and the face liveness check.</p>
			<button class="btn-primary allow-btn" onclick={onAllow}>Allow Camera</button>
			<button class="modal-link" onclick={onDecline}>No thanks, enter manually</button>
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

	.modal {
		background: var(--bg-card);
		border-radius: 12px;
		padding: 2rem;
		max-width: 360px;
		width: 100%;
		text-align: center;
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.08);
	}

	.modal-title {
		font-family: 'DM Sans', system-ui, sans-serif;
		font-size: 1.25rem;
		font-weight: 700;
		color: var(--text);
		margin: 0 0 0.75rem;
	}

	.modal-desc {
		color: var(--text-muted);
		font-size: 0.875rem;
		margin-bottom: 1.5rem;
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

	.allow-btn {
		width: 100%;
		margin-bottom: 0.625rem;
	}

	.modal-link {
		background: none;
		border: none;
		cursor: pointer;
		color: var(--text-muted);
		font-size: 0.8125rem;
		font-family: inherit;
		padding: 0;
	}

	.modal-link:hover {
		color: var(--text-secondary);
		text-decoration: underline;
	}
</style>
