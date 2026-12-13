// features/settings/service.ts
// Device-only display/behaviour prefs persisted in localStorage (no backend
// by design — theme and notification choices are per-device, not per-account,
// so they intentionally never leave the browser).

import { browser } from '$app/environment';

export interface SettingsPrefs {
	theme: 'light' | 'dark';
	pushNotifications: boolean;
	emailNotifications: boolean;
}

export const DEFAULT_PREFS: SettingsPrefs = {
	theme: 'light',
	pushNotifications: true,
	emailNotifications: false,
};

const PREFS_KEY = 'settings_prefs';

// localStorage persistence
// Safe against corrupt JSON; server render returns defaults.
const readPrefs = (): SettingsPrefs => {
	if (!browser) return { ...DEFAULT_PREFS };
	try {
		const stored = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as Record<string, unknown> | null;
		// Pick known keys explicitly and validate their types: retired
		// preferences (the old GPS/camera toggles) must not be carried forward
		// and re-saved, and corrupt values must not override the defaults.
		const theme = stored?.theme;
		const push = stored?.pushNotifications;
		const email = stored?.emailNotifications;
		return {
			theme: theme === 'dark' ? 'dark' : 'light',
			pushNotifications: typeof push === 'boolean' ? push : DEFAULT_PREFS.pushNotifications,
			emailNotifications: typeof email === 'boolean' ? email : DEFAULT_PREFS.emailNotifications,
		};
	} catch {
		return { ...DEFAULT_PREFS };
	}
};

export const getPrefs = (): SettingsPrefs => ({ ...readPrefs() });

export const savePrefs = (prefs: SettingsPrefs): void => {
	if (!browser) return;
	localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
};