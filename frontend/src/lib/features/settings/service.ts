// features/settings/service.ts
// Device-only display/behaviour prefs persisted in localStorage (no backend
// by design — theme and push-notification choices are per-device, not
// per-account, so they intentionally never leave the browser).

import { browser } from '$app/environment';

export interface SettingsPrefs {
	theme: 'light' | 'dark';
	pushNotifications: boolean;
}

export const DEFAULT_PREFS: SettingsPrefs = {
	theme: 'light',
	pushNotifications: true,
};

const PREFS_KEY = 'settings_prefs';

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null;

// Pick known keys explicitly and validate their types. Retired preferences
// (the old GPS/camera and email toggles) must not survive a read or a write,
// and corrupt values must not override the defaults.
const normalizePrefs = (value: unknown): SettingsPrefs => {
	const stored: Record<string, unknown> = isRecord(value) ? value : {};
	const theme = stored.theme;
	const push = stored.pushNotifications;
	return {
		theme: theme === 'dark' || theme === 'light' ? theme : DEFAULT_PREFS.theme,
		pushNotifications: typeof push === 'boolean' ? push : DEFAULT_PREFS.pushNotifications,
	};
};

// localStorage persistence
// Safe against corrupt JSON; server render returns defaults.
const readPrefs = (): SettingsPrefs => {
	if (!browser) return { ...DEFAULT_PREFS };
	try {
		return normalizePrefs(JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null'));
	} catch {
		return { ...DEFAULT_PREFS };
	}
};

export const getPrefs = (): SettingsPrefs => ({ ...readPrefs() });

export const savePrefs = (prefs: SettingsPrefs): void => {
	if (!browser) return;
	localStorage.setItem(PREFS_KEY, JSON.stringify(normalizePrefs(prefs)));
};
