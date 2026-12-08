import type { PersistentStore } from "../save/save-repository";

// The store's contract is the save repository's port, as the synchronous
// one was before #137 A4a: the save depends on no platform code.
export type { PersistentStore };

/**
 * The platform contracts (#137 A0): what the app asks of the browser or of a
 * native shell, and nothing more. `bootstrap.ts` assembles one
 * `PlatformServices` and hands it down; nothing below it reads
 * `window.localStorage`, `navigator.wakeLock` or `document.visibilityState`,
 * and nothing below it asks which platform it runs on. The browser's
 * implementations are DOM-based (`browser-platform.ts`); a native shell's
 * are Capacitor's App plugin and its store Preferences (`native-platform.ts`).
 * Only `src/platform/` may import Capacitor: the choice between the two
 * (`create-platform-services.ts`) and the native services.
 * `GameController`, the model, the planner and the save codec import none of
 * this (docs/decisions.md, "Architecture").
 */
export interface PlatformServices {
  /**
   * The durable key-value store the save, the hint flags, the language and
   * the safety acknowledgement are kept in, the app's only way to it (A4a).
   */
  readonly store: PersistentStore;
  readonly lifecycle: AppLifecycle;
  readonly backNavigation: BackNavigation;
  readonly wakeLock: WakeLockService;
}

/** What the dive screen does as the app leaves and comes back to the foreground. */
export interface LifecycleListener {
  /** The app is hidden or frozen: it may be reclaimed without another event. */
  background(): void;
  /** The app is visible again. */
  foreground(): void;
}

/** The app going to the background and coming back (#137 A5). */
export interface AppLifecycle {
  /** The app is in the foreground now. */
  readonly inForeground: boolean;
  /**
   * Calls `background` and `foreground` once per change. An app already in
   * the background when the watch starts is reported so at once. Returns
   * the function that stops watching.
   */
  watch(listener: LifecycleListener): () => void;
}

/**
 * Handles the platform's back action and returns true, or returns false to
 * leave it to the handler registered before it.
 */
export type BackHandler = () => boolean;

/**
 * The platform's back action: Android's system and gesture back (#137 A6).
 * Handlers are asked newest first, so the topmost screen or overlay answers
 * before what is under it; when none handles it, the platform does what it
 * does without the app (a native app exits). What the app registers is
 * A6's policy (#296, docs/decisions.md): over a dive, what is open closes,
 * the topmost first, and with nothing open the help pauses the dive; the
 * safety text after the gate, the unavailable site's panel, the game over
 * and the debriefing, its help closed first, go back to the setup screen,
 * the start destination, as their buttons do. Each screen registers as it
 * opens and removes its handler as it goes. The gate, the setup screen and
 * the start error register nothing, so back leaves the app from them.
 * `BackHandlerStack` (back-handlers.ts) asks the handlers in that order.
 */
export interface BackNavigation {
  /** Registers `handler`; returns the function that removes it. */
  onBack(handler: BackHandler): () => void;
}

/**
 * Keeps the screen on while held (#137 A9). `hold()` while the dive is on
 * screen and the app in the foreground, `release()` when it leaves either.
 * Where the platform has no wake lock or refuses one, both do nothing.
 */
export interface WakeLockService {
  /** The platform holds the lock right now. */
  readonly held: boolean;
  hold(): void;
  release(): void;
}
