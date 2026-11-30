// The first-run safety acknowledgement (#305, #137 C5), kept in the page's
// storage so the gate asks once per version of its text.
//
// Legacy has no safety screen and keeps no acknowledgement: a load opens on
// the gas setup (src/state.js 232). docs/decisions.md ("Safety and claims")
// asks for a first-run acknowledgement before public distribution, and the
// #305 row there records how this client keeps it. What is stored is the
// version of the safety text that was accepted. Only the current version
// counts: none, an older one, a newer one (a text this client does not show)
// or a value this client did not write asks again, and so does storage that
// cannot be read.
import type { PersistentStore } from "../platform/platform-services";

/**
 * The version of the gate's safety text. Raise it whenever that text changes,
 * in any locale, so every reader is asked to accept the new text, and set
 * SAFETY_TEXT_FINGERPRINT below to the value its test then prints: the test
 * (src/app/safety-acknowledgement.test.ts) fails until both are updated.
 */
export const SAFETY_TEXT_VERSION = 1;

/**
 * SHA-256 of every `wreck.safety.*` string in every locale, keys included, as
 * the test computes it: the gate's eyebrow, heading, summary, notices,
 * methodology and Accept, whose "I understand" is what the reader states.
 * Kept beside the version so a change of the text and its bump are one edit.
 */
export const SAFETY_TEXT_FINGERPRINT =
  "202e8ad7ba0b5fc69520933bad8726f3e772e817a5e853361b2b15c8e657e9fe";

export const SAFETY_ACKNOWLEDGEMENT_STORAGE_KEY = "diving-simulator.safety-acknowledged";

export interface SafetyAcknowledgement {
  /** Whether this page's reader has accepted the current text. */
  acknowledged(): boolean;
  /**
   * The gate was accepted: kept for the next load. Storage that cannot be
   * written keeps it for this page only, and the next load asks again.
   */
  accept(): void;
}

/** A version written exactly as this client writes one, else null. */
export function parseAcknowledgedVersion(value: string | null): number | null {
  return value !== null && /^[1-9][0-9]{0,8}$/.test(value) ? Number(value) : null;
}

/**
 * Reads the acknowledgement once, as the page loads, and writes Accept
 * through (#137 A4a), as the language choice is kept. Never rejects.
 */
export async function loadSafetyAcknowledgement(
  store: PersistentStore,
  version: number = SAFETY_TEXT_VERSION,
): Promise<SafetyAcknowledgement> {
  let acknowledged: boolean;
  try {
    acknowledged =
      parseAcknowledgedVersion(await store.get(SAFETY_ACKNOWLEDGEMENT_STORAGE_KEY)) === version;
  } catch {
    acknowledged = false;
  }
  return {
    acknowledged: () => acknowledged,
    accept: () => {
      acknowledged = true;
      // Private browsing or a full quota: nothing breaks, the gate asks again.
      void store
        .set(SAFETY_ACKNOWLEDGEMENT_STORAGE_KEY, String(version))
        .catch(() => undefined);
    },
  };
}
