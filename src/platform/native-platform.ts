import { App } from "@capacitor/app";
import type { PluginListenerHandle } from "@capacitor/core";

import { BackHandlerStack } from "./back-handlers";
import { createBrowserPlatformServices } from "./browser-platform";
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
  /** The browser's services, whose store and wake lock the shell keeps. */
  readonly browser?: PlatformServices;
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
 *   inactive at start to the foreground.
 * - The back is a `BackHandlerStack` asked on the plugin's `backButton`. A
 *   listener for it turns off the plugin's own back, which walks the
 *   WebView's history, so where no handler takes the back this does what the
 *   plugin documents: back through the history where the WebView has some,
 *   otherwise `App.exitApp()`, which finishes the activity.
 * - The store and the wake lock stay the WebView's (`browser-platform.ts`):
 *   the store through Capacitor Preferences, flushed on pause, is A5b's, and
 *   whether the WebView's Wake Lock API holds under Capacitor is checked on
 *   the device (#294).
 *
 * Resolves once the plugin's listeners are added and the app's state read,
 * so `lifecycle.inForeground` is known when the app is handed the services.
 */
export async function createNativePlatformServices(
  environment: NativeEnvironment = {},
): Promise<NativePlatformServices> {
  const browser = environment.browser ?? createBrowserPlatformServices();
  const historyBack = environment.historyBack ?? (() => window.history.back());
  const lifecycle = new NativeLifecycle();
  const backNavigation = new BackHandlerStack();
  let changeReported = false;
  const report = (inForeground: boolean) => {
    changeReported = true;
    lifecycle.report(inForeground);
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
    // Unread, the app is taken to be in the foreground, where it starts.
    console.error(error);
  }

  return {
    store: browser.store,
    lifecycle,
    backNavigation,
    wakeLock: browser.wakeLock,
    dispose: async () => {
      await Promise.all(handles.map((handle) => handle.remove()));
    },
  };
}

/** `AppLifecycle` over the state the App plugin reports. */
class NativeLifecycle implements AppLifecycle {
  #inForeground = true;
  readonly #watchers = new Set<{ readonly listener: LifecycleListener }>();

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

  /** Tells every watcher once per change; a state already held changes nothing. */
  report(inForeground: boolean): void {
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
