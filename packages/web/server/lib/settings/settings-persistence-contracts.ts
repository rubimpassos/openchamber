import type { SettingsSurface } from './settings-files.js';

export interface SettingsReadOptions {
  surface?: SettingsSurface | null;
  client?: string | null;
  readonly seedPreferences?: boolean;
}

export interface SettingsPersistOptions extends SettingsReadOptions {
  readonly replaceKeys?: readonly string[];
}

export interface SettingsWriteOptions extends SettingsReadOptions {
  changedKeys?: Iterable<string> | null;
}
