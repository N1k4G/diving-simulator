import { Preferences } from "@capacitor/preferences";

import type { PersistentStore } from "./platform-services";

/** The calls of Capacitor's Preferences plugin the store makes, for tests to stand in for. */
export interface PreferencesCalls {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}

/**
 * The native shell's `PersistentStore` (#294, #137 A5b): Capacitor's
 * Preferences plugin, which on Android is the app's `SharedPreferences`
 * (`PreferencesPlugin.java`), kept outside the WebView's storage.
 *
 * Each call hands its operation to the plugin inside the call, as the
 * browser's store does, and settles with the plugin's answer: a `set` or
 * `remove` resolves once the plugin has applied it (`Editor.apply()`: in the
 * app's preferences at once, its write to disk queued, and an applied write
 * still in flight is finished before the activity changes state, as the
 * `apply()` documentation says) and rejects where the plugin refuses it or
 * cannot be reached. `apply()` reports no failure of the disk write itself,
 * so a full disk is not seen here. No call throws.
 */
export function preferencesPersistentStore(
  preferences: PreferencesCalls = Preferences,
): PersistentStore {
  return {
    get: async (key) => (await preferences.get({ key })).value ?? null,
    set: async (key, value) => {
      await preferences.set({ key, value });
    },
    remove: async (key) => {
      await preferences.remove({ key });
    },
  };
}

/** The WebView's `localStorage`, as far as the migration reads it. */
export interface WebStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
}

/** Set in the native store once the WebView's storage has been copied into it. */
export const WEB_STORAGE_MIGRATED_KEY = "diving-simulator.web-storage-migrated";

/**
 * Copies what a native build before #294's store kept in the WebView's
 * `localStorage` (the save, the language, the safety acknowledgement, the
 * hint flags) into `store`, once. Every key is copied, so none is missed,
 * but only where `store` holds none: a value there is newer. The mark is set
 * last, so a copy cut short is taken up again at the next start, and
 * `localStorage` is left as it was, so nothing is lost if the copy is never
 * taken. Resolves true where it copied, false where the mark was already
 * set; rejects where either store fails.
 */
export async function migrateWebStorage(
  store: PersistentStore,
  webStorage: () => WebStorage,
): Promise<boolean> {
  if ((await store.get(WEB_STORAGE_MIGRATED_KEY)) !== null) {
    return false;
  }
  const storage = webStorage();
  const entries: [string, string][] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    const value = key === null ? null : storage.getItem(key);
    if (key !== null && value !== null) {
      entries.push([key, value]);
    }
  }
  for (const [key, value] of entries) {
    if ((await store.get(key)) === null) {
      await store.set(key, value);
    }
  }
  await store.set(WEB_STORAGE_MIGRATED_KEY, "1");
  return true;
}
