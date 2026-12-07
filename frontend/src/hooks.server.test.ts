import { afterEach, describe, expect, it, vi } from 'vitest';
import { handle } from './hooks.server';

type RunOptions = {
	protocol?: string;
	status?: number;
	headers?: Record<string, string>;
};

const run = async (
	pathname: string,
	{ protocol = 'https:', status = 200, headers = {} }: RunOptions = {}
) => {
	const url = new URL(`${protocol}//attendly.test${pathname}`);
	return handle({
		event: { url, request: new Request(url, { headers }) },
		resolve: (async () => new Response('ok', { status })) as never
	} as never);
};

afterEach(() => {
	vi.unstubAllEnvs();
});

describe('security headers hook', () => {
	it('adds the baseline headers without disturbing the response', async () => {
		const response = await run('/admin', { status: 201 });

		expect(response.status).toBe(201);
		expect(await response.text()).toBe('ok');
		expect(response.headers.get('x-content-type-options')).toBe('nosniff');
		expect(response.headers.get('x-frame-options')).toBe('DENY');
		expect(response.headers.get('referrer-policy')).toBe(
			'strict-origin-when-cross-origin'
		);
		expect(response.headers.get('permissions-policy')).toContain('camera=(self)');
		expect(response.headers.get('permissions-policy')).toContain('microphone=()');
		expect(response.headers.get('cross-origin-opener-policy')).toBe('same-origin');
	});

	it('marks portal and auth routes as noindex', async () => {
		const paths = [
			'/admin',
			'/admin/users',
			'/professor/dashboard',
			'/student/scan',
			'/auth/login'
		];
		for (const path of paths) {
			const response = await run(path);
			expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
		}

		const publicPage = await run('/about');
		expect(publicPage.headers.get('x-robots-tag')).toBeNull();
	});

	it('does not match a prefix without a path boundary', async () => {
		const response = await run('/administrator');
		expect(response.headers.get('x-robots-tag')).toBeNull();
	});

	it('emits HSTS only over HTTPS in production', async () => {
		const dev = await run('/admin', { protocol: 'https:' });
		expect(dev.headers.get('strict-transport-security')).toBeNull();

		vi.stubEnv('NODE_ENV', 'production');

		const insecure = await run('/admin', { protocol: 'http:' });
		expect(insecure.headers.get('strict-transport-security')).toBeNull();

		const secure = await run('/admin', { protocol: 'https:' });
		expect(secure.headers.get('strict-transport-security')).toBe(
			'max-age=31536000; includeSubDomains'
		);
	});

	it('honours a TLS-terminating proxy forwarded scheme', async () => {
		vi.stubEnv('NODE_ENV', 'production');

		const proxied = await run('/admin', {
			protocol: 'http:',
			headers: { 'x-forwarded-proto': 'HTTPS' }
		});
		expect(proxied.headers.get('strict-transport-security')).toBe(
			'max-age=31536000; includeSubDomains'
		);

		const plain = await run('/admin', {
			protocol: 'http:',
			headers: { 'x-forwarded-proto': 'http' }
		});
		expect(plain.headers.get('strict-transport-security')).toBeNull();
	});
});
