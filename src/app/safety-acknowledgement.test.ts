import { describe, expect, it } from "vitest";

import {
  keyValuePersistentStore,
  type KeyValueStore,
} from "../platform/browser-platform";
import type { PersistentStore } from "../platform/platform-services";
import { SUPPORTED_LOCALES, messageCatalog } from "./i18n/catalog";
import {
  SAFETY_ACKNOWLEDGEMENT_STORAGE_KEY,
  SAFETY_TEXT_FINGERPRINT,
  SAFETY_TEXT_VERSION,
  loadSafetyAcknowledgement,
  parseAcknowledgedVersion,
} from "./safety-acknowledgement";

function memoryStore(entries: Record<string, string> = {}): KeyValueStore & { entries: Record<string, string> } {
  return {
    entries,
    getItem: (key) => entries[key] ?? null,
    setItem: (key, value) => {
      entries[key] = value;
    },
    removeItem: (key) => {
      delete entries[key];
    },
  };
}

/** Read once, through the browser's store over `store` (#137 A4a). */
const load = (store: () => KeyValueStore, version?: number) =>
  loadSafetyAcknowledgement(keyValuePersistentStore(store), version);

const failingStore: KeyValueStore = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
  removeItem: () => {
    throw new Error("SecurityError");
  },
};

/**
 * Every `wreck.safety.*` string the gate shows, in every locale, keys
 * included, so a new string on the gate changes it too. The language switch
 * (`setup.language.switch`) and the review's Back (`setup.unavailableSite.back`)
 * are not part of what the reader accepts.
 */
async function safetyTextFingerprint(): Promise<string> {
  const lines: string[] = [];
  for (const locale of SUPPORTED_LOCALES) {
    const messages = messageCatalog[locale];
    for (const key of Object.keys(messages).filter((name) => name.startsWith("wreck.safety.")).sort()) {
      lines.push(`${locale}\t${key}\t${messages[key]}`);
    }
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(lines.join("\n")));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("safety acknowledgement (#305)", () => {
  it("accepts exactly the versions this client writes", () => {
    expect(parseAcknowledgedVersion("1")).toBe(1);
    expect(parseAcknowledgedVersion("12")).toBe(12);
    for (const value of [null, "", "0", "01", "1.0", " 1", "1 ", "-1", "true", "\"1\"", "1e0", "0x1", "9999999999"]) {
      expect(parseAcknowledgedVersion(value), String(value)).toBeNull();
    }
  });

  it("nothing stored asks; Accept writes the current version under its key", async () => {
    const store = memoryStore();
    const acknowledgement = await load(() => store);
    expect(acknowledgement.acknowledged()).toBe(false);
    acknowledgement.accept();
    expect(acknowledgement.acknowledged()).toBe(true);
    expect(store.entries).toEqual({ [SAFETY_ACKNOWLEDGEMENT_STORAGE_KEY]: String(SAFETY_TEXT_VERSION) });
    expect((await load(() => store)).acknowledged()).toBe(true);
  });

  it("only the current version counts: an older, a newer or a malformed one asks again", async () => {
    expect((await load(() => memoryStore({ [SAFETY_ACKNOWLEDGEMENT_STORAGE_KEY]: "3" }), 3)).acknowledged()).toBe(true);
    for (const value of ["2", "4", "", "yes", "03", "{\"version\":3}"]) {
      const store = memoryStore({ [SAFETY_ACKNOWLEDGEMENT_STORAGE_KEY]: value });
      const acknowledgement = await load(() => store, 3);
      expect(acknowledgement.acknowledged(), value).toBe(false);
      acknowledgement.accept();
      expect(store.entries[SAFETY_ACKNOWLEDGEMENT_STORAGE_KEY], value).toBe("3");
    }
  });

  it("storage that cannot be read asks, and never throws", async () => {
    const throwing = await load(() => failingStore);
    expect(throwing.acknowledged()).toBe(false);
    expect(() => throwing.accept()).not.toThrow();
    const unreachable = await load(() => {
      throw new Error("SecurityError: localStorage is not available");
    });
    expect(unreachable.acknowledged()).toBe(false);
    expect(() => unreachable.accept()).not.toThrow();
  });

  it("a refused write holds for this page only, and the next load asks again", async () => {
    const entries: Record<string, string> = {};
    const refusing: PersistentStore = {
      get: (key) => Promise.resolve(entries[key] ?? null),
      set: () => Promise.reject(new Error("QuotaExceededError")),
      remove: () => Promise.resolve(),
    };
    const acknowledgement = await loadSafetyAcknowledgement(refusing);
    acknowledgement.accept();
    expect(acknowledgement.acknowledged()).toBe(true);
    // The refusal arrives and is swallowed: no unhandled rejection.
    await Promise.resolve();
    expect((await loadSafetyAcknowledgement(refusing)).acknowledged()).toBe(false);
  });

  it("the safety text is the one SAFETY_TEXT_VERSION was set for", async () => {
    const fingerprint = await safetyTextFingerprint();
    expect(
      fingerprint,
      `safety text changed: bump SAFETY_TEXT_VERSION and update the fingerprint (SAFETY_TEXT_FINGERPRINT = "${fingerprint}")`,
    ).toBe(SAFETY_TEXT_FINGERPRINT);
  });
});
