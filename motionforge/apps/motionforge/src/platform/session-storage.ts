/**
 * Small key/value port for UI preferences (last opened project, theme).
 * Distinct from `@mf/persistence`: that stores project data through an
 * adapter; this stores ephemeral shell preferences and is allowed to fail.
 */
export interface PreferencePort {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export function createPreferencePort(): PreferencePort {
  const safe = (): Storage | null => {
    try {
      return globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  };
  return {
    get(key) {
      try { return safe()?.getItem(key) ?? null; } catch { return null; }
    },
    set(key, value) {
      try { safe()?.setItem(key, value); } catch { /* ignore */ }
    },
    remove(key) {
      try { safe()?.removeItem(key); } catch { /* ignore */ }
    },
  };
}
