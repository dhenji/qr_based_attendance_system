import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/svelte';
import { getPrefs, savePrefs } from '$lib/features/settings/service';

vi.mock('$lib/features/auth/store.svelte', () => ({
	authState: { user: { securityQuestionSet: false } }
}));

vi.mock('$lib/features/auth/service', () => ({
	setSecurityQuestion: vi.fn()
}));

vi.mock('$lib/features/notifications/poll', () => ({
	requestNotificationPermission: vi.fn().mockResolvedValue(null)
}));

vi.mock('$lib/components/MfaSettings.svelte', async () => ({
	default: (await import('$lib/components/Skeleton.svelte')).default
}));

import Page from './+page.svelte';

describe('professor settings notifications', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it('renders the push toggle without the retired email toggle', () => {
		render(Page);

		expect(screen.getByText('Push notifications')).toBeInTheDocument();
		expect(screen.queryByText('Email notifications')).not.toBeInTheDocument();
	});

	it('persists push notification changes to device preferences', async () => {
		savePrefs({ theme: 'light', pushNotifications: true });
		render(Page);

		await fireEvent.click(screen.getByRole('checkbox', { name: 'Push notifications' }));

		expect(getPrefs().pushNotifications).toBe(false);
	});
});
