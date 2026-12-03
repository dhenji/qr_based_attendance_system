<script lang="ts">
	import QRScanner from '$lib/features/liveness/components/QRScanner.svelte';

	// Entry step: QR camera, image upload, and manual session-code entry.
	// The page owns the verification state machine; this component owns only
	// the file input and its local upload indicator.

	interface Props {
		sessionCode: string;
		qrActive: boolean;
		verifying: boolean;
		onToggleQr: () => void;
		onVerify: (code: string) => Promise<void>;
		onError: (message: string | null) => void;
		onBack: () => void;
	}

	let {
		sessionCode = $bindable(''),
		qrActive,
		verifying,
		onToggleQr,
		onVerify,
		onError,
		onBack
	}: Props = $props();

	let uploading = $state(false);
	let fileInput: HTMLInputElement | null = $state(null);

	const handleUploadClick = () => {
		fileInput?.click();
	};

	const handleFileChange = async (event: Event) => {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file || uploading) return;
		uploading = true;
		onError(null);
		try {
			const { Html5Qrcode } = await import('html5-qrcode');
			const scanner = new Html5Qrcode('upload-qr-reader');
			const decoded = await scanner.scanFile(file, false);
			try { scanner.clear(); } catch { /* ignore */ }
			if (!decoded) {
				onError('Could not read a QR code from that image. Try another image or enter the code manually.');
				return;
			}
			await onVerify(decoded);
		} catch {
			onError('Could not read a QR code from that image. Try another image or enter the code manually.');
		} finally {
			uploading = false;
			input.value = '';
		}
	};
</script>

<div class="page">
	<div class="page-header">
		<button class="back-btn" onclick={onBack}>
			← <span>Back</span>
		</button>
		<h1>Scan to Attend</h1>
	</div>

	<div aria-live="polite" class="sr-only">
		{verifying ? 'Verifying session code' : uploading ? 'Reading QR image' : ''}
	</div>

	<!-- QR Code Scanner (primary) -->
	<section class="card">
		<h2 class="section-title">Scan Session QR Code</h2>
		<div class="viewport" class:inactive={!qrActive}>
			{#if !qrActive}
				<div class="inactive-content">
					<p class="inactive-title">Camera inactive</p>
					<p class="inactive-hint">Click "Start Camera" to begin</p>
				</div>
			{:else}
				<div class="viewfinder">
					<span class="corner tl"></span>
					<span class="corner tr"></span>
					<span class="corner bl"></span>
					<span class="corner br"></span>
					<QRScanner active={qrActive} onScanned={(code) => void onVerify(code)} />
					<div class="scan-line"></div>
				</div>
			{/if}
		</div>

		{#if verifying}
			<p class="footnote" aria-live="polite">Verifying session…</p>
		{:else}
			<p class="footnote">Align the QR code within the frame, or upload an image below.</p>
		{/if}

		<div class="camera-actions">
			<button
				class={qrActive ? 'btn-danger' : 'btn-primary'}
				onclick={onToggleQr}
				disabled={verifying || uploading}
			>
				{qrActive ? 'Stop Camera' : 'Start Camera'}
			</button>
			<button class="btn-secondary" disabled={uploading || qrActive} onclick={handleUploadClick}>
				{uploading ? 'Reading…' : 'Upload QR image'}
			</button>
		</div>

		<div id="upload-qr-reader" style="display: none;"></div>
		<input
			bind:this={fileInput}
			type="file"
			accept="image/*"
			style="display: none;"
			onchange={handleFileChange}
		/>

		<p class="footnote">
			Point the camera at the session QR code shown on the projector, or upload a
			screenshot/photo of it.
		</p>
	</section>

	<!-- Manual entry -->
	<section class="card">
		<h2 class="section-title">Session Code (manual entry)</h2>
		<div class="code-row">
			<input
				class="form-input code-input code-input-plain"
				placeholder="Enter code from projector (e.g. wan9YQXY)"
				aria-label="Session code"
				autocomplete="off"
				spellcheck={false}
				bind:value={sessionCode}
			/>
			<button class="btn-secondary" disabled={verifying} onclick={() => void onVerify(sessionCode)}>
				{verifying ? 'Verifying…' : 'Verify Code'}
			</button>
		</div>
	</section>

	<p class="footnote">
		Scan the QR code (or enter a code manually), complete session confirmation, then
		finish face liveness.
	</p>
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

	.code-row {
		display: flex;
		gap: 0.75rem;
	}

	.code-input {
		flex: 1;
		min-width: 0;
		font-family: 'JetBrains Mono', monospace;
		letter-spacing: 0.1em;
		text-transform: uppercase;
	}

	.code-input-plain {
		text-transform: none;
	}

	/* Intentional scan-action size: the shared variants supply the colors. */
	.btn-primary,
	.btn-secondary,
	/* Intentional outline danger variant for the scan cancel action. */
	.btn-danger {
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

	.btn-danger {
		background: var(--bg-card);
		border: 1px solid var(--danger);
		color: var(--danger);
	}

	.btn-danger:hover:not(:disabled) {
		background: var(--danger-bg);
	}

	.btn-danger:disabled {
		opacity: 0.6;
		cursor: not-allowed;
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

	.viewport.inactive {
		background: var(--bg-muted);
	}

	.inactive-content {
		text-align: center;
		color: var(--text-muted);
	}

	.inactive-title {
		margin: 0;
		font-size: 0.875rem;
	}

	.inactive-hint {
		margin: 0.25rem 0 0;
		font-size: 0.75rem;
	}

	.viewfinder {
		position: relative;
		width: 100%;
		height: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.viewfinder :global(video) {
		width: 100%;
		height: 100%;
	}

	.corner {
		position: absolute;
		width: 22px;
		height: 22px;
		border: 0 solid var(--border);
		z-index: 2;
	}

	.corner.tl {
		top: 16px;
		left: 16px;
		border-top-width: 4px;
		border-left-width: 4px;
		border-top-left-radius: 8px;
	}

	.corner.tr {
		top: 16px;
		right: 16px;
		border-top-width: 4px;
		border-right-width: 4px;
		border-top-right-radius: 8px;
	}

	.corner.bl {
		bottom: 16px;
		left: 16px;
		border-bottom-width: 4px;
		border-left-width: 4px;
		border-bottom-left-radius: 8px;
	}

	.corner.br {
		bottom: 16px;
		right: 16px;
		border-bottom-width: 4px;
		border-right-width: 4px;
		border-bottom-right-radius: 8px;
	}

	.scan-line {
		position: absolute;
		left: 0;
		right: 0;
		height: 3px;
		background: linear-gradient(90deg, transparent, var(--accent), transparent);
		top: 50%;
		animation: scan 2s ease-in-out infinite;
		z-index: 2;
		pointer-events: none;
	}

	@keyframes scan {
		0%,
		100% {
			top: 10%;
		}
		50% {
			top: 90%;
		}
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

	@media (prefers-reduced-motion: reduce) {
		.scan-line {
			animation: none;
		}
	}

	@media (max-width: 480px) {
		.camera-actions {
			flex-direction: column;
		}

		.code-row {
			flex-direction: column;
		}

		.code-row .btn-secondary {
			width: 100%;
		}
	}
</style>
