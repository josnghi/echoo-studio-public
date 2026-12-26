import type { Locale } from './i18n';

/** A per-browser language preference, deliberately independent of the local control plane. */
export const LOCALE_STORAGE_KEY = 'echoo.locale';

const locales: readonly Locale[] = ['vi', 'en'];

export function readLocalePreference(): Locale {
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return locales.find((locale) => locale === stored) ?? 'vi';
  } catch {
    return 'vi';
  }
}

export function storeLocalePreference(locale: Locale): void {
  try {
    if (locale === 'vi') window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    else window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // The choice still applies in this tab when browser storage is blocked.
  }
}
