/**
 * The Studio's colour scheme. `system` follows the operating system through
 * `prefers-color-scheme`; `light` and `dark` override it by setting `data-theme` on the root, which
 * the token blocks in `styles.css` key on.
 */
export type ThemePreference = 'system' | 'light' | 'dark';

export const THEME_STORAGE_KEY = 'echoo.theme';

const preferences: readonly ThemePreference[] = ['system', 'light', 'dark'];

/** A per-browser convenience only: unreadable or blocked storage simply means `system`. */
export function readThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return preferences.find((preference) => preference === stored) ?? 'system';
  } catch {
    return 'system';
  }
}

export function storeThemePreference(preference: ThemePreference): void {
  try {
    if (preference === 'system') window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // The choice still applies to this page; it just will not be remembered.
  }
}

export function applyThemePreference(preference: ThemePreference): void {
  const root = document.documentElement;
  if (preference === 'system') delete root.dataset.theme;
  else root.dataset.theme = preference;
}
