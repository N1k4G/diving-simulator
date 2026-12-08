import { describe, expect, it, vi } from "vitest";

import {
  WEB_STORAGE_MIGRATED_KEY,
  migrateWebStorage,
  preferencesPersistentStore,
  type PreferencesCalls,
  type WebStorage,
} from "../../src/platform/preferences-store";
import { HINT_DONE_KEY, HINT_IDS, HINT_STORAGE_PREFIX } from "../../src/app/onboarding-hints";
import { LOCALE_STORAGE_KEY } from "../../src/app/i18n/locale-preference";
import { SAFETY_ACKNOWLEDGEMENT_STORAGE_KEY } from "../../src/app/safety-acknowledgement";
import {
  LEGACY_SAVE_STORAGE_KEY,
  SAVE_GAME_STORAGE_KEY,
  serialStore,
} from "../../src/save/save-repository";

// The native store (#294, #137 A5b) over a stand-in for Capacitor's
// Preferences plugin, which on Android answers each call on its own thread.

vi.mock("@capacitor/preferences", () => ({ Preferences: {} }));

/** Preferences as the plugin keeps them; each call answered when the test says, or at once. */
class FakePreferences implements PreferencesCalls {
  readonly values = new Map<string, string>();
  readonly calls: string[] = [];
  /** Where set, calls wait for `answer()`. */
  held = false;
  refuse: ((method: string, key: string) => boolean) | null = null;
  readonly #waiting: (() => void)[] = [];

  get = vi.fn(({ key }: { key: string }) =>
    this.#call("get", key, () => ({ value: this.values.get(key) ?? null })),
  );
  set = vi.fn(({ key, value }: { key: string; value: string }) =>
    this.#call("set", key, () => void this.values.set(key, value)),
  );
  remove = vi.fn(({ key }: { key: string }) =>
    this.#call("remove", key, () => void this.values.delete(key)),
  );

  /** Answers the oldest held call. */
  answer(): void {
    this.#waiting.shift()?.();
  }

  #call<T>(method: string, key: string, apply: () => T): Promise<T> {
    this.calls.push(`${method} ${key}`);
    return new Promise<T>((resolve, reject) => {
      const settle = () => {
        if (this.refuse?.(method, key)) reject(new Error(`${method} refused`));
        else resolve(apply());
      };
      if (this.held) this.#waiting.push(settle);
      else settle();
    });
  }
}

class FakeWebStorage implements WebStorage {
  readonly values: Map<string, string>;
  constructor(entries: Record<string, string> = {}) {
    this.values = new Map(Object.entries(entries));
  }
  get length(): number {
    return this.values.size;
  }
  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
}

describe("the native store over Capacitor Preferences (#294)", () => {
  it("maps get, set and remove onto the plugin, a missing value read as null", async () => {
    const preferences = new FakePreferences();
    const store = preferencesPersistentStore(preferences);
    expect(await store.get("k")).toBeNull();
    await store.set("k", "v");
    expect(preferences.set).toHaveBeenCalledWith({ key: "k", value: "v" });
    expect(await store.get("k")).toBe("v");
    await store.remove("k");
    expect(preferences.remove).toHaveBeenCalledWith({ key: "k" });
    expect(await store.get("k")).toBeNull();
    // The web's fallback answers undefined for a key it never held.
    preferences.get.mockResolvedValueOnce({ value: undefined as unknown as null });
    expect(await store.get("k")).toBeNull();
  });

  it("hands each call to the plugin inside the call, and settles with its answer", async () => {
    const preferences = new FakePreferences();
    preferences.held = true;
    const store = preferencesPersistentStore(preferences);
    let settled = false;
    const write = store.set("k", "v").then(() => (settled = true));
    expect(preferences.calls).toEqual(["set k"]);
    await Promise.resolve();
    expect(settled).toBe(false);
    preferences.answer();
    await write;
    expect(settled).toBe(true);
  });

  it("rejects, never throws, where the plugin refuses or cannot be reached", async () => {
    const preferences = new FakePreferences();
    preferences.refuse = () => true;
    const store = preferencesPersistentStore(preferences);
    await expect(store.get("k")).rejects.toThrow("get refused");
    await expect(store.set("k", "v")).rejects.toThrow("set refused");
    await expect(store.remove("k")).rejects.toThrow("remove refused");
    preferences.set.mockImplementationOnce(() => {
      throw new Error("no bridge");
    });
    let call: Promise<void> | undefined;
    expect(() => (call = store.set("k", "v"))).not.toThrow();
    await expect(call).rejects.toThrow("no bridge");
  });

  it("keeps the order serialStore puts its calls in, a refusal included", async () => {
    const preferences = new FakePreferences();
    preferences.held = true;
    preferences.refuse = (method) => method === "remove";
    const store = serialStore(preferencesPersistentStore(preferences));
    const first = store.set("a", "1");
    const second = store.remove("a");
    const third = store.set("a", "2");
    expect(preferences.calls).toEqual(["set a"]);
    preferences.answer();
    await first;
    await vi.waitFor(() => expect(preferences.calls).toEqual(["set a", "remove a"]));
    preferences.answer();
    await expect(second).rejects.toThrow("remove refused");
    await vi.waitFor(() => expect(preferences.calls).toHaveLength(3));
    preferences.answer();
    await third;
    expect(preferences.values.get("a")).toBe("2");
  });
});

describe("the WebView's storage copied into the native store (#294)", () => {
  /** Every key the app keeps (the save, its legacy key, the language, the safety acknowledgement, the hint flags). */
  const APP_KEYS = [
    SAVE_GAME_STORAGE_KEY,
    LEGACY_SAVE_STORAGE_KEY,
    LOCALE_STORAGE_KEY,
    SAFETY_ACKNOWLEDGEMENT_STORAGE_KEY,
    HINT_DONE_KEY,
    ...HINT_IDS.map((id) => HINT_STORAGE_PREFIX + id),
  ];

  it("copies every key the app kept there, marks it done and leaves the WebView's storage as it was", async () => {
    const entries = Object.fromEntries(APP_KEYS.map((key, index) => [key, `value ${index}`]));
    const web = new FakeWebStorage(entries);
    const preferences = new FakePreferences();
    expect(await migrateWebStorage(preferencesPersistentStore(preferences), () => web)).toBe(true);
    expect(Object.fromEntries(preferences.values)).toEqual({
      ...entries,
      [WEB_STORAGE_MIGRATED_KEY]: "1",
    });
    expect(Object.fromEntries(web.values)).toEqual(entries);
    expect(preferences.calls.at(-1)).toBe(`set ${WEB_STORAGE_MIGRATED_KEY}`);
  });

  it("copies once: marked done, it reads nothing more", async () => {
    const preferences = new FakePreferences();
    preferences.values.set(WEB_STORAGE_MIGRATED_KEY, "1");
    const webStorage = vi.fn(() => new FakeWebStorage({ [SAVE_GAME_STORAGE_KEY]: "old" }));
    expect(await migrateWebStorage(preferencesPersistentStore(preferences), webStorage)).toBe(false);
    expect(webStorage).not.toHaveBeenCalled();
    expect(preferences.values.has(SAVE_GAME_STORAGE_KEY)).toBe(false);
  });

  it("keeps a value the native store already holds, the newer one", async () => {
    const preferences = new FakePreferences();
    preferences.values.set(SAVE_GAME_STORAGE_KEY, "native");
    const web = new FakeWebStorage({ [SAVE_GAME_STORAGE_KEY]: "web", [LOCALE_STORAGE_KEY]: "de" });
    await migrateWebStorage(preferencesPersistentStore(preferences), () => web);
    expect(preferences.values.get(SAVE_GAME_STORAGE_KEY)).toBe("native");
    expect(preferences.values.get(LOCALE_STORAGE_KEY)).toBe("de");
  });

  it("is not marked done where a copy is refused, so the next start copies what is missing", async () => {
    const web = new FakeWebStorage({ [LOCALE_STORAGE_KEY]: "de", [SAVE_GAME_STORAGE_KEY]: "save" });
    const preferences = new FakePreferences();
    preferences.refuse = (method, key) => method === "set" && key === SAVE_GAME_STORAGE_KEY;
    const store = preferencesPersistentStore(preferences);
    await expect(migrateWebStorage(store, () => web)).rejects.toThrow("set refused");
    expect(preferences.values.has(WEB_STORAGE_MIGRATED_KEY)).toBe(false);
    expect(web.values.get(SAVE_GAME_STORAGE_KEY)).toBe("save");

    preferences.refuse = null;
    expect(await migrateWebStorage(store, () => web)).toBe(true);
    expect(preferences.values.get(SAVE_GAME_STORAGE_KEY)).toBe("save");
    expect(preferences.values.get(WEB_STORAGE_MIGRATED_KEY)).toBe("1");
  });

  it("rejects where the WebView's storage cannot be read, and marks nothing", async () => {
    const preferences = new FakePreferences();
    const blocked = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    await expect(migrateWebStorage(preferencesPersistentStore(preferences), blocked)).rejects.toThrow(
      "blocked",
    );
    expect(preferences.values.size).toBe(0);
  });

  it("marks an empty WebView storage done at once", async () => {
    const preferences = new FakePreferences();
    expect(await migrateWebStorage(preferencesPersistentStore(preferences), () => new FakeWebStorage())).toBe(
      true,
    );
    expect(preferences.calls).toEqual([`get ${WEB_STORAGE_MIGRATED_KEY}`, `set ${WEB_STORAGE_MIGRATED_KEY}`]);
  });
});
