import { beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_PREFS, getPrefs, savePrefs, type SettingsPrefs } from './service';

const PREFS_KEY = 'settings_prefs';

describe('settings service', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it('exposes only theme and push notification defaults', () => {
		expect(DEFAULT_PREFS).toEqual({ theme: 'light', pushNotifications: true });
	});

	it('returns defaults when nothing is stored', () => {
		expect(getPrefs()).toEqual(DEFAULT_PREFS);
	});

	it('returns defaults when the stored value is corrupt JSON', () => {
		localStorage.setItem(PREFS_KEY, '{not json');
		expect(getPrefs()).toEqual(DEFAULT_PREFS);
	});

	it('returns defaults when the stored JSON is not an object', () => {
		localStorage.setItem(PREFS_KEY, JSON.stringify('not-a-prefs-object'));
		expect(getPrefs()).toEqual(DEFAULT_PREFS);
	});

	it('round-trips known preferences', () => {
		const prefs = { theme: 'dark' as const, pushNotifications: false };
		savePrefs(prefs);
		expect(getPrefs()).toEqual(prefs);
	});

	it('drops retired GPS/camera and email keys instead of carrying them forward', () => {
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
			pushNotifications: false
		});
	});

	it('does not re-persist a stored retired key when preferences are saved', () => {
		localStorage.setItem(
			PREFS_KEY,
			JSON.stringify({ theme: 'dark', pushNotifications: false, emailNotifications: true })
		);

		savePrefs(getPrefs());

		expect(JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}')).toEqual({
			theme: 'dark',
			pushNotifications: false
		});
	});

	it('persists only known keys when a stale shape reaches savePrefs', () => {
		const stale = {
			theme: 'dark',
			pushNotifications: false,
			emailNotifications: true
		} as unknown as SettingsPrefs;

		savePrefs(stale);

		expect(JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}')).toEqual({
			theme: 'dark',
			pushNotifications: false
		});
	});

	it('falls back per field when a stored value has the wrong type', () => {
		localStorage.setItem(
			PREFS_KEY,
			JSON.stringify({
				theme: 'blue',
				pushNotifications: 'yes'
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
