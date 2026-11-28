/** Centralized, typed application configuration. One place, no scattered constants. */
export interface AppConfig {
  readonly appName: string;
  readonly version: string;
  readonly storageNamespace: string;
  readonly themeStorageKey: string;
  readonly lastProjectKey: string;
  readonly autosaveDebounceMs: number;
  readonly defaultTheme: 'dark' | 'light';
}

export const APP_CONFIG: AppConfig = Object.freeze({
  appName: 'MOTIONFORGE',
  version: '0.1.0-stage1',
  storageNamespace: 'motionforge',
  themeStorageKey: 'motionforge.theme',
  lastProjectKey: 'motionforge.lastProjectId',
  autosaveDebounceMs: 1200,
  defaultTheme: 'dark',
});
