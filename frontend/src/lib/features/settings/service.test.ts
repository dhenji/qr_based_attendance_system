import { beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_PREFS, getPrefs, savePrefs } from './service';

const PREFS_KEY = 'settings_prefs';

describe('settings service', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it('returns defaults when nothing is stored', () => {
		expect(getPrefs()).toEqual(DEFAULT_PREFS);
	});

	it('returns defaults when the stored value is corrupt JSON', () => {
		localStorage.setItem(PREFS_KEY, '{not json');
		expect(getPrefs()).toEqual(DEFAULT_PREFS);
	});

	it('round-trips known preferences', () => {
		const prefs = { theme: 'dark' as const, pushNotifications: false, emailNotifications: true };
		savePrefs(prefs);
		expect(getPrefs()).toEqual(prefs);
	});

	it('drops retired GPS/camera keys instead of carrying them forward', () => {
		localStorage.setItem(
			PREFS_KEY,
			JSON.stringify({
				theme: 'dark',
				pushNotifications: false,
				emailNotifications: true,
				shareGps: false,
				cameraScanning: false
			})
		);

		expect(getPrefs()).toEqual({
			theme: 'dark',
			pushNotifications: false,
			emailNotifications: true
		});
	});

	it('falls back per field when a stored value has the wrong type', () => {
		localStorage.setItem(
			PREFS_KEY,
			JSON.stringify({
				theme: 'blue',
				pushNotifications: 'yes',
				emailNotifications: 1
			})
		);

		expect(getPrefs()).toEqual(DEFAULT_PREFS);
	});

	it('returns a copy, so callers cannot mutate the defaults', () => {
		const first = getPrefs();
		first.theme = 'dark';
		expect(getPrefs().theme).toBe('light');
	});
});
