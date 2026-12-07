import adapter from '@sveltejs/adapter-auto';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import { visualizer } from 'rollup-plugin-visualizer';
import { svelteTesting } from '@testing-library/svelte/vite';

// SvelteKit's CSP types are not exported from the package root, so this
// mirrors the host-source shape its config accepts.
type CspHostSource =
	| `${string}://${string}.${string}`
	| `http://localhost:${number}`
	| `https://localhost:${number}`
	| `ws://localhost:${number | '*'}`;

// Optional later upgrade to full offline precaching:
//   npm i -D vite-plugin-pwa
// and add VitePWA() here + a post-build script (see docs/architecture/frontend-architecture.md).
export default defineConfig(({ mode }) => {
	// Vite does not copy `.env` values into `process.env` before loading the
	// config, so `loadEnv` is what makes the documented `.env` setup visible.
	// Real environment variables (CI, Docker Compose, Vercel) still win.
	const env = loadEnv(mode, process.cwd(), '');

	// Dev proxy target. Defaults to localhost for manual dev; in Docker Compose
	// set VITE_API_PROXY_TARGET=http://api:8000 so the frontend container can
	// reach the api service. Read at config-load time (Node), not in the browser.
	const apiProxyTarget =
		process.env.VITE_API_PROXY_TARGET ||
		env.VITE_API_PROXY_TARGET ||
		'http://localhost:8000';

	// CSP needs the API origin so the browser can reach a separately hosted
	// backend (Vercel frontend + Fly.io API). When the app is served same-origin
	// (demo preview / local dev through the Vite proxy), `'self'` carries the
	// requests and no extra origin is needed.
	const apiOrigin = ((): CspHostSource | null => {
		const raw = env.PUBLIC_API_URL;
		if (!raw) return null;
		try {
			return new URL(raw).origin as CspHostSource;
		} catch {
			return null;
		}
	})();

	// The HMR websocket and the documented localhost API fallback only exist
	// while developing. A production bundle must not allow loopback origins it
	// never uses. Vite sets NODE_ENV=production before loading this config for
	// a build; `vite preview` loads it the same way.
	const devConnectSrc: CspHostSource[] =
		process.env.NODE_ENV === 'production'
			? []
			: ['http://localhost:8000', 'ws://localhost:*', 'ws://127.0.0.1:*'];

	return {
		// api/client.ts reads import.meta.env.PUBLIC_API_URL / PUBLIC_MOCK_MODE.
		// Vite only exposes VITE_* to the browser by default, so without this the
		// PUBLIC_* values never reach the bundle and mock mode can never engage.
		envPrefix: ['VITE_', 'PUBLIC_'],
		// Dev-only proxy: lets a single tunneled frontend origin (e.g. a
		// Cloudflare quick tunnel) reach the backend without a second tunnel or
		// CORS changes. Backend stays on localhost and is never exposed directly.
		server: {
			// Allow the dev server to be reached through a tunnel (e.g. Cloudflare
			// quick tunnels) in addition to localhost. Dev-only; not for production.
			allowedHosts: ['.trycloudflare.com', 'localhost', '127.0.0.1'],
			proxy: {
				'/api': {
					target: apiProxyTarget,
					changeOrigin: true,
					xfwd: true,
					headers: { origin: 'http://localhost:5173' }
				}
			}
		},
		build: {
			rollupOptions: {
				output: {
					manualChunks(id) {
						if (id.includes('node_modules/@mediapipe/tasks-vision')) return 'mediapipe';
						if (id.includes('node_modules/html5-qrcode')) return 'html5qrcode';
						if (id.includes('node_modules/leaflet')) return 'leaflet';
						if (id.includes('node_modules/qrcode')) return 'qrcode';
						if (id.includes('node_modules/zod')) return 'zod';
						return undefined;
					}
				}
			}
		},
		plugins: [
			sveltekit({
				compilerOptions: {
					// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
					runes: ({ filename }) =>
						filename.split(/[/\\]/).includes('node_modules') ? undefined : true
				},

				// adapter-auto only supports some environments, see https://svelte.dev/docs/kit/adapter-auto for a list.
				// If your environment is not supported, or you settled on a specific environment, switch out the adapter.
				// See https://svelte.dev/docs/kit/adapters for more information about adapters.
				adapter: adapter(),
				// CSP must live here rather than svelte.config.js: passing any
				// options to the SvelteKit Vite plugin makes it ignore that file.
				csp: {
					// Nonces for SSR pages, hashes for anything prerendered. The
					// inline theme script in app.html uses `%sveltekit.nonce%`.
					mode: 'auto',
					directives: {
						'default-src': ['self'],
						'script-src': ['self', 'wasm-unsafe-eval', 'https://challenges.cloudflare.com'],
						// Leaflet writes inline styles at runtime, and SvelteKit
						// adds a nonce for the styles it renders.
						'style-src': ['self', 'unsafe-inline', 'https://fonts.googleapis.com'],
						'style-src-attr': ['unsafe-inline'],
						'font-src': ['self', 'https://fonts.gstatic.com'],
						'img-src': ['self', 'data:', 'blob:', 'https://*.tile.openstreetmap.org'],
						'connect-src': [
							'self',
							...(apiOrigin ? [apiOrigin] : []),
							'https://photon.komoot.io',
							'https://challenges.cloudflare.com',
							...devConnectSrc
						],
						// MediaPipe loads its wasm runtime from /wasm and may spawn
						// blob workers; html5-qrcode uses a blob worker too.
						'worker-src': ['self', 'blob:'],
						'frame-src': ['https://challenges.cloudflare.com'],
						'frame-ancestors': ['none'],
						'base-uri': ['self'],
						'form-action': ['self'],
						'object-src': ['none'],
						'manifest-src': ['self']
					}
				}
			}),
			process.env.ANALYZE === 'true'
				? visualizer({ filename: 'stats.html', gzipSize: true, brotliSize: true })
				: null,
			svelteTesting()
		].filter(Boolean) as any,
		test: {
			environment: 'jsdom',
			setupFiles: ['./src/test-setup.ts'],
			coverage: {
				provider: 'v8',
				reporter: ['text', 'lcov'],
				reportsDirectory: './coverage',
				include: ['src/lib/**/*.{ts,svelte}'],
				exclude: ['**/*.test.ts', '**/*.spec.ts', 'src/test-setup.ts'],
				thresholds: {
					statements: 20,
					branches: 16,
					functions: 15,
					lines: 23
				}
			}
		}
	};
});
