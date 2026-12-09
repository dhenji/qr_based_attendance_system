// features/auth/store.test.ts
// First-time activation must leave a usable session behind (issue #510).
//
// `POST /auth/change-password` bumps the backend's token_version, revoking the
// pair the client arrived with. The store therefore has to adopt the
// replacement pair from the response instead of only clearing local flags —
// otherwise the next request 401s and the failed refresh reports "session
// expired" after a successful password change.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

vi.mock('$lib/features/auth/service', () => ({
	changePassword: vi.fn(),
	me: vi.fn(),
	login: vi.fn(),
	logout: vi.fn(),
	register: vi.fn(),
	resendLoginOtp: vi.fn(),
	resetPassword: vi.fn(),
	resetPasswordAuthenticated: vi.fn(),
	verifyLoginOtp: vi.fn(),
	verifyMfa: vi.fn(),
	disableMfa: vi.fn(),
}));

import type { MeResponse, TokenResponse } from '$lib/shared/types';
import { changePassword, me } from '$lib/features/auth/service';
import { authState, doChangePassword } from './store.svelte';
import { getAccessToken, getRefreshToken } from './tokens';

const FRESH_TOKENS: TokenResponse = {
	access_token: 'fresh-access-token',
	refresh_token: 'fresh-refresh-token',
	mfa_pending: false,
	preauth_token: null,
	otp_pending: false,
	otp_token: null,
	must_change_password: false,
};

const ADMIN_ME: MeResponse = {
	id: 42,
	role: 'admin',
	first_name: 'Activated',
	last_name: 'Admin',
	email: 'admin@isu.edu.ph',
	mfa_enabled: false,
	security_question_set: true,
	must_change_password: false,
	last_login: null,
	face_enrolled: null,
	face_enrolled_at: null,
	face_embedding_version: null,
	claim_status: null,
};

describe('doChangePassword', () => {
	beforeEach(() => {
		authState.user = null;
		authState.status = 'idle';
		authState.mustChangePassword = false;
		authState.error = null;
	});

	afterEach(() => {
		localStorage.clear();
		vi.clearAllMocks();
	});

	it('adopts the replacement token pair and re-reads /auth/me', async () => {
		vi.mocked(changePassword).mockResolvedValue(FRESH_TOKENS);
		vi.mocked(me).mockResolvedValue(ADMIN_ME);

		await doChangePassword('TempPass1!', 'PermanentPass2!', 'First pet?', 'Rex');

		expect(changePassword).toHaveBeenCalledWith(
			'TempPass1!',
			'PermanentPass2!',
			'First pet?',
			'Rex'
		);
		// The replacement pair survives a later refresh/page load.
		expect(getAccessToken()).toBe('fresh-access-token');
		expect(getRefreshToken()).toBe('fresh-refresh-token');
		// Server truth, not local flag patching.
		expect(me).toHaveBeenCalled();
		expect(authState.status).toBe('authenticated');
		expect(authState.user?.role).toBe('admin');
		expect(authState.user?.mustChangePassword).toBe(false);
		expect(authState.user?.securityQuestionSet).toBe(true);
		expect(authState.mustChangePassword).toBe(false);
		expect(authState.error).toBeNull();
	});

	it('surfaces the failure and keeps the previous session when the server rejects', async () => {
		vi.mocked(changePassword).mockRejectedValue(new Error('Current password is incorrect'));

		await expect(doChangePassword('wrong', 'PermanentPass2!')).rejects.toThrow(
			'Current password is incorrect'
		);

		expect(authState.error).toBe('Current password is incorrect');
		expect(me).not.toHaveBeenCalled();
	});
});
