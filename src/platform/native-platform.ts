import { App } from "@capacitor/app";
import type { PluginListenerHandle } from "@capacitor/core";

import type { LifecycleDocument } from "../app/lifecycle";
import { BackHandlerStack } from "./back-handlers";
import { createBrowserPlatformServices } from "./browser-platform";
import {
  migrateWebStorage,
  preferencesPersistentStore,
  type WebStorage,
} from "./preferences-store";
import type {
  AppLifecycle,
  LifecycleListener,
  PlatformServices,
} from "./platform-services";

/**
 * What the native services read besides the App plugin, for tests to stand
 * in for. Each defaults to the WebView's own.
 */
export interface NativeEnvironment {
  /** The browser's services, whose wake lock the shell keeps. */
  readonly browser?: PlatformServices;
  /** The WebView's `localStorage`, copied into the native store once. */
  readonly webStorage?: () => WebStorage;
  /** The WebView's page, whose visibility the foreground waits for. */
  readonly document?: LifecycleDocument;
  /** Walks the WebView's history back one entry. */
  readonly historyBack?: () => void;
}

/** The native services, and the removal of the App plugin's listeners. */
export interface NativePlatformServices extends PlatformServices {
  readonly backNavigation: BackHandlerStack;
  /** Removes every listener these services added to the App plugin. */
  dispose(): Promise<void>;
}

/**
 * A native shell's platform services (#294, #296), assembled by
 * `createPlatformServices` under Capacitor, and the only code that imports its
 * App plugin.
 *
 * - The lifecycle is Android's pause and resume through the App plugin, in
 *   place of the page's visibility and `freeze`. Its `appStateChange` is
 *   watched too: `resume` comes only after a first `pause`, and `getState()`
 *   reports inactive until the activity's first `onResume`, so the change
 *   that `appStateChange` reports there is what brings an app read as
 *   inactive at start to the foreground. The app is in the foreground only
 *   while the plugin reports it active and the page is visible: the plugin
 *   reports `onResume` before the WebView shows the page again, and a wake
 *   lock asked for then, on a hidden page, is refused (#357 pre-review), so
 *   the foreground waits for the page's `visibilitychange` to visible. A
 *   pause in the meantime leaves it in the background, told nothing.
 * - The back is a `BackHandlerStack` asked on the plugin's `backButton`. A
 *   listener for it turns off the plugin's own back, which walks the
 *   WebView's history, so where no handler takes the back this does what the
 *   plugin documents: back through the history where the WebView has some,
 *   otherwise `App.exitApp()`, which finishes the activity.
 * - The store is Capacitor Preferences (`preferences-store.ts`, #137 A5b),
 *   into which what the WebView's `localStorage` held is copied once, before
 *   the app is handed it. On the plugin's `pause` the lifecycle reports the
 *   background inside the listener, and the app's background save is made
 *   there: with nothing else pending, its `set` is handed to the plugin in
 *   that same task, and otherwise as soon as the write before it is
 *   answered, as the WebView's JavaScript runs on in the background
 *   (Capacitor's `KeepRunning`, true by default). The save resolves with the
 *   plugin's answer, which the app awaits and shows where refused (#282).
 *   Capacitor delivers `pause` to the WebView after `onPause()` has returned
 *   and holds no part of the activity for it, so nothing here can delay
 *   Android: a save `apply()`d before the activity stops is on disk when the
 *   stop completes, and one applied after is written moments later.
 * - The wake lock stays the WebView's (`browser-platform.ts`): whether its
 *   Wake Lock API holds under Capacitor is checked on the device (#294).
 *
 * Resolves once the plugin's listeners are added, the app's state read and
 * the WebView's storage copied, so `lifecycle.inForeground` is known and the
 * store holds what the app kept when the app is handed the services.
 */
export async function createNativePlatformServices(
  environment: NativeEnvironment = {},
): Promise<NativePlatformServices> {
  const browser = environment.browser ?? createBrowserPlatformServices();
  const store = preferencesPersistentStore();
  // Taken up again at the next start where it fails; the app goes on with
  // what the native store holds.
  const migrated = migrateWebStorage(
    store,
    environment.webStorage ?? (() => window.localStorage),
  ).catch((error: unknown) => console.error(error));
  const historyBack = environment.historyBack ?? (() => window.history.back());
  const lifecycle = new NativeLifecycle(environment.document ?? document);
  const backNavigation = new BackHandlerStack();
  let changeReported = false;
  const report = (active: boolean) => {
    changeReported = true;
    lifecycle.report(active);
  };

  const handles: PluginListenerHandle[] = await Promise.all([
    App.addListener("pause", () => report(false)),
    App.addListener("resume", () => report(true)),
    App.addListener("appStateChange", ({ isActive }) => report(isActive)),
    App.addListener("backButton", ({ canGoBack }) => {
      if (backNavigation.back()) {
        return;
      }
      if (canGoBack) {
        historyBack();
      } else {
        App.exitApp().catch((error: unknown) => console.error(error));
      }
    }),
  ]);

  try {
    const { isActive } = await App.getState();
    // A change reported while the state was read is the newer word.
    if (!changeReported) {
      lifecycle.report(isActive);
    }
  } catch (error) {
    // Unread, the app is taken to be active, as it starts; the page's
    // visibility still decides.
    console.error(error);
  }
  await migrated;

  return {
    store,
    lifecycle,
    backNavigation,
    wakeLock: browser.wakeLock,
    dispose: async () => {
      lifecycle.stop();
      await Promise.all(handles.map((handle) => handle.remove()));
    },
  };
}

/**
 * `AppLifecycle` over the state the App plugin reports and the page's
 * visibility: in the foreground while the one says active and the other
 * visible.
 */
class NativeLifecycle implements AppLifecycle {
  readonly #doc: LifecycleDocument;
  readonly #onVisibilityChange = () => this.#update();
  #active = true;
  #inForeground: boolean;
  readonly #watchers = new Set<{ readonly listener: LifecycleListener }>();

  constructor(doc: LifecycleDocument) {
    this.#doc = doc;
    this.#inForeground = this.#visible();
    doc.addEventListener("visibilitychange", this.#onVisibilityChange);
  }

  get inForeground(): boolean {
    return this.#inForeground;
  }

  watch(listener: LifecycleListener): () => void {
    // An entry of its own, so the same listener watching twice is told twice
    // and each stop stops one.
    const entry = { listener };
    this.#watchers.add(entry);
    if (!this.#inForeground) {
      listener.background();
    }
    return () => {
      this.#watchers.delete(entry);
    };
  }

  /** What the App plugin reports: the activity active or not. */
  report(active: boolean): void {
    this.#active = active;
    this.#update();
  }

  /** Stops following the page's visibility. */
  stop(): void {
    this.#doc.removeEventListener("visibilitychange", this.#onVisibilityChange);
  }

  #visible(): boolean {
    return this.#doc.visibilityState !== "hidden";
  }

  /** Tells every watcher once per change; a state already held changes nothing. */
  #update(): void {
    const inForeground = this.#active && this.#visible();
    if (inForeground === this.#inForeground) {
      return;
    }
    this.#inForeground = inForeground;
    for (const entry of [...this.#watchers]) {
      // One stopped by a watcher told before it is not told.
      if (!this.#watchers.has(entry)) {
        continue;
      }
      if (inForeground) {
        entry.listener.foreground();
      } else {
        entry.listener.background();
      }
    }
  }
}
