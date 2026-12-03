/** Centralized, typed application configuration. One place, no scattered constants. */
export interface AppConfig {
  readonly appName: string;
  readonly version: string;
  readonly storageNamespace: string;
  readonly themeStorageKey: string;
  /** BUG-69 (R8): "Keep notifications until I dismiss them" (SC 2.2.1, turn the time limit off). */
  readonly keepNoticesStorageKey: string;
  readonly lastProjectKey: string;
  readonly autosaveDebounceMs: number;
  readonly defaultTheme: 'dark' | 'light';
}

export const APP_CONFIG: AppConfig = Object.freeze({
  appName: 'MOTIONFORGE',
  // The release version; equal to package.json (tests/unit/release-version.test.ts).
  version: '1.0.0-rc.1',
  storageNamespace: 'motionforge',
  themeStorageKey: 'motionforge.theme',
  keepNoticesStorageKey: 'motionforge.keepNotices',
  lastProjectKey: 'motionforge.lastProjectId',
  autosaveDebounceMs: 1200,
  defaultTheme: 'dark',
});
