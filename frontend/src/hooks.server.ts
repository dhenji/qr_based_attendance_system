import type { Handle, RequestEvent } from '@sveltejs/kit';

// Portal and auth routes are private application surfaces. The page bodies are
// gated client-side (the JWT lives in localStorage, so the SSR server cannot
// authorize them), but search engines should never index even the shell.
const NOINDEX_PREFIXES = ['/admin', '/professor', '/student', '/auth'];

const PERMISSIONS_POLICY = [
	'camera=(self)',
	'geolocation=(self)',
	'microphone=()',
	'payment=()',
	'usb=()'
].join(', ');

const isNoindexPath = (pathname: string): boolean =>
	NOINDEX_PREFIXES.some(
		(prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
	);

/**
 * A TLS-terminating proxy (the Cloudflare demo tunnel, or adapter-node behind
 * a load balancer) forwards plain HTTP to the app, so the request URL alone
 * reports `http:`. Trust the first `X-Forwarded-Proto` value for HSTS; sending
 * the header over plain HTTP is harmless because browsers ignore it.
 */
const isHttpsRequest = (event: RequestEvent): boolean => {
	if (event.url.protocol === 'https:') return true;
	const forwarded = event.request.headers.get('x-forwarded-proto');
	return forwarded?.split(',')[0]?.trim().toLowerCase() === 'https';
};

/**
 * Baseline security headers for every response that reaches SvelteKit.
 *
 * CSP is configured separately in `vite.config.ts` (the SvelteKit plugin's
 * `csp` option) because SvelteKit must generate the per-response nonce and
 * set the header itself. Static assets served by the adapter/edge bypass this
 * hook; `vercel.json` mirrors the static-safe subset for that layer.
 */
export const handle: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);

	// `resolve` returns a mutable Response; updating it in place preserves
	// streaming bodies and multiple `Set-Cookie` headers.
	response.headers.set('x-content-type-options', 'nosniff');
	response.headers.set('x-frame-options', 'DENY');
	response.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
	response.headers.set('permissions-policy', PERMISSIONS_POLICY);
	response.headers.set('cross-origin-opener-policy', 'same-origin');
	response.headers.set('x-dns-prefetch-control', 'off');

	if (isNoindexPath(event.url.pathname)) {
		response.headers.set('x-robots-tag', 'noindex, nofollow');
	}

	// Only over real TLS in a production build. Sending HSTS from localhost
	// would make the browser force HTTPS for every localhost project, not just
	// this one, so it is gated on a production build.
	if (isHttpsRequest(event) && process.env.NODE_ENV === 'production') {
		response.headers.set(
			'strict-transport-security',
			'max-age=31536000; includeSubDomains'
		);
	}

	return response;
};
