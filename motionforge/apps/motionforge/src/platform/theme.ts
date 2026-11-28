/**
 * Theme persistence adapter. `localStorage` never appears outside this file, so
 * the shell stays testable in jsdom and Node alike.
 */
export type ThemeName = 'dark' | 'light';

export interface ThemePort {
  read(): ThemeName | null;
  write(theme: ThemeName): void;
}

export function createThemePort(storageKey: string): ThemePort {
  const safeStorage = (): Storage | null => {
    try {
      return globalThis.localStorage ?? null;
    } catch {
      return null; // private mode / blocked storage
    }
  };
  return {
    read() {
      const value = safeStorage()?.getItem(storageKey);
      return value === 'dark' || value === 'light' ? value : null;
    },
    write(theme) {
      try {
        safeStorage()?.setItem(storageKey, theme);
      } catch {
        /* a blocked theme preference must never break the app */
      }
    },
  };
}

export function applyTheme(theme: ThemeName): void {
  document.documentElement.dataset['theme'] = theme;
}

/**
 * Resolve the initial theme deterministically: a stored user choice wins,
 * otherwise the product default.
 *
 * Deliberately NOT keyed off `prefers-color-scheme`: browsers report "light"
 * when the user has never expressed a preference, so trusting it would silently
 * override the product's own default for most first-time users. The toggle is
 * the user's explicit choice and is persisted.
 */
export function resolveInitialTheme(stored: ThemeName | null, fallback: ThemeName): ThemeName {
  return stored ?? fallback;
}
