import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BackHandlerStack } from "../../src/platform/back-handlers";
import {
  BROWSER_BACK_NAVIGATION,
  createBrowserPlatformServices,
  type KeyValueStore,
} from "../../src/platform/browser-platform";
import { createPlatformServices } from "../../src/platform/create-platform-services";
import { createNativePlatformServices } from "../../src/platform/native-platform";
import type { LifecycleDocument, WakeLockLike } from "../../src/app/lifecycle";
import type { PlatformServices } from "../../src/platform/platform-services";
import {
  WEB_STORAGE_MIGRATED_KEY,
  type WebStorage,
} from "../../src/platform/preferences-store";
import { createInitialDiveState } from "../../src/core/dive-state";
import { encodeSaveGame } from "../../src/save/save-game";
import {
  LocalSaveRepository,
  SAVE_GAME_STORAGE_KEY,
  serialStore,
} from "../../src/save/save-repository";

// The native shell's services (#294, #296) over Capacitor's App plugin, which
// is stood in for here: what Android reports is emitted by the test.

type PluginListener = (event: unknown) => void;

const plugin = vi.hoisted(() => {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const state = { isActive: true, stateRead: Promise.resolve() };
  return {
    listeners,
    state,
    App: {
      addListener: vi.fn(async (name: string, listener: (event: unknown) => void) => {
        const set = listeners.get(name) ?? new Set();
        listeners.set(name, set);
        set.add(listener);
        return { remove: async () => void set.delete(listener) };
      }),
      getState: vi.fn(async () => {
        await state.stateRead;
        return { isActive: state.isActive };
      }),
      exitApp: vi.fn(async () => undefined),
    },
  };
});
const capacitor = vi.hoisted(() => ({ native: false }));

/**
 * Capacitor's Preferences plugin (#137 A5b): what it holds, the calls it was
 * handed, and, where `held`, each call answered only when the test says.
 */
const preferences = vi.hoisted(() => {
  const values = new Map<string, string>();
  const calls: string[] = [];
  const waiting: (() => void)[] = [];
  const control = { held: false, refuse: false };
  const call = <T>(name: string, apply: () => T): Promise<T> => {
    calls.push(name);
    return new Promise<T>((resolve, reject) => {
      const settle = () => (control.refuse ? reject(new Error("refused")) : resolve(apply()));
      if (control.held) waiting.push(settle);
      else settle();
    });
  };
  return {
    values,
    calls,
    control,
    answer: () => waiting.shift()?.(),
    reset: () => {
      values.clear();
      calls.length = 0;
      waiting.length = 0;
      control.held = false;
      control.refuse = false;
    },
    Preferences: {
      get: ({ key }: { key: string }) =>
        call(`get ${key}`, () => ({ value: values.get(key) ?? null })),
      set: ({ key, value }: { key: string; value: string }) =>
        call(`set ${key}`, () => void values.set(key, value)),
      remove: ({ key }: { key: string }) => call(`remove ${key}`, () => void values.delete(key)),
    },
  };
});

vi.mock("@capacitor/app", () => ({ App: plugin.App }));
vi.mock("@capacitor/preferences", () => ({ Preferences: preferences.Preferences }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => capacitor.native },
}));

/** What Android reports through the plugin. */
function emit(name: string, event: unknown = undefined): void {
  for (const listener of [...(plugin.listeners.get(name) ?? [])]) {
    (listener as PluginListener)(event);
  }
}

function listenerCount(): number {
  return [...plugin.listeners.values()].reduce((sum, set) => sum + set.size, 0);
}

class MemoryStore implements KeyValueStore {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
}

/** The WebView's page: its visibility, set by the test. */
class FakeDocument {
  visibilityState: DocumentVisibilityState = "visible";
  readonly listeners = new Set<() => void>();
  addEventListener(type: string, listener: () => void): void {
    if (type === "visibilitychange") this.listeners.add(listener);
  }
  removeEventListener(type: string, listener: () => void): void {
    if (type === "visibilitychange") this.listeners.delete(listener);
  }
  set(state: DocumentVisibilityState): void {
    this.visibilityState = state;
    for (const listener of [...this.listeners]) listener();
  }
}

let page = new FakeDocument();
const pageDocument = () => page as unknown as LifecycleDocument;

/** A wake lock that, as the browser's, refuses a hidden page. */
function wakeLockOn(doc: FakeDocument) {
  const requests: DocumentVisibilityState[] = [];
  const wakeLock: WakeLockLike = {
    request: async () => {
      requests.push(doc.visibilityState);
      if (doc.visibilityState === "hidden") {
        throw new DOMException("hidden", "NotAllowedError");
      }
      return { released: false, release: async () => undefined, addEventListener: () => undefined };
    },
  };
  return { requests, wakeLock };
}

function browser(wakeLock: WakeLockLike | null = null): PlatformServices {
  const storage = new MemoryStore();
  return createBrowserPlatformServices({
    storage: () => storage,
    document: pageDocument(),
    wakeLock,
  });
}

/** The native services' environment over this test's page and an empty WebView storage. */
function environment(wakeLock: WakeLockLike | null = null) {
  return { browser: browser(wakeLock), document: pageDocument(), webStorage: webStorage() };
}

function recorder() {
  const calls: string[] = [];
  return {
    calls,
    listener: {
      background: () => calls.push("background"),
      foreground: () => calls.push("foreground"),
    },
  };
}

/** The WebView's `localStorage`, holding `entries`. */
function webStorage(entries: Record<string, string> = {}): () => WebStorage {
  const keys = Object.keys(entries);
  return () => ({
    length: keys.length,
    key: (index) => keys[index] ?? null,
    getItem: (key) => entries[key] ?? null,
  });
}

beforeEach(() => {
  page = new FakeDocument();
  preferences.reset();
  plugin.listeners.clear();
  plugin.state.isActive = true;
  plugin.state.stateRead = Promise.resolve();
  vi.clearAllMocks();
  capacitor.native = false;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the native lifecycle (#294)", () => {
  it("maps the plugin's pause and resume to background and foreground, once per change", async () => {
    const platform = await createNativePlatformServices(environment());
    const { calls, listener } = recorder();
    platform.lifecycle.watch(listener);
    expect(platform.lifecycle.inForeground).toBe(true);
    expect(calls).toEqual([]);

    emit("pause");
    expect(platform.lifecycle.inForeground).toBe(false);
    // onStop's appStateChange follows onPause's pause: no second background.
    emit("appStateChange", { isActive: false });
    emit("pause");
    expect(calls).toEqual(["background"]);

    // onResume reports appStateChange before resume: one foreground.
    emit("appStateChange", { isActive: true });
    emit("resume");
    expect(platform.lifecycle.inForeground).toBe(true);
    expect(calls).toEqual(["background", "foreground"]);
  });

  it("reports an app already in the background at once, to every watch", async () => {
    plugin.state.isActive = false;
    const platform = await createNativePlatformServices(environment());
    expect(platform.lifecycle.inForeground).toBe(false);
    const first = recorder();
    platform.lifecycle.watch(first.listener);
    expect(first.calls).toEqual(["background"]);

    // Read as inactive before the activity's first onResume, the app comes to
    // the foreground by appStateChange: the plugin sends no resume before a pause.
    emit("appStateChange", { isActive: true });
    expect(first.calls).toEqual(["background", "foreground"]);
    const second = recorder();
    platform.lifecycle.watch(second.listener);
    expect(second.calls).toEqual([]);
  });

  it("takes a change reported while the state is read over the state read", async () => {
    let answer: () => void = () => undefined;
    plugin.state.stateRead = new Promise((resolve) => (answer = resolve));
    const pending = createNativePlatformServices(environment());
    await vi.waitFor(() => expect(plugin.App.getState).toHaveBeenCalled());
    emit("pause");
    // The read began before the pause, so it answers active.
    answer();
    const platform = await pending;
    expect(platform.lifecycle.inForeground).toBe(false);
  });

  it("takes the app to be in the foreground where its state cannot be read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    plugin.App.getState.mockRejectedValueOnce(new Error("bridge"));
    const platform = await createNativePlatformServices(environment());
    expect(platform.lifecycle.inForeground).toBe(true);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it("comes to the foreground only once the page is visible, so the wake lock is asked for on a visible page", async () => {
    const { requests, wakeLock } = wakeLockOn(page);
    const platform = await createNativePlatformServices(environment(wakeLock));
    const { calls, listener } = recorder();
    // As the dive screen does (src/app/wreck-app.ts).
    platform.lifecycle.watch({
      background: () => {
        listener.background();
        platform.wakeLock.release();
      },
      foreground: () => {
        listener.foreground();
        platform.wakeLock.hold();
      },
    });
    platform.wakeLock.hold();
    await vi.waitFor(() => expect(platform.wakeLock.held).toBe(true));

    emit("pause");
    page.set("hidden");
    emit("appStateChange", { isActive: false });
    // onResume reports the app active before the WebView shows the page.
    emit("appStateChange", { isActive: true });
    emit("resume");
    expect(platform.lifecycle.inForeground).toBe(false);
    expect(calls).toEqual(["background"]);

    page.set("visible");
    expect(calls).toEqual(["background", "foreground"]);
    await vi.waitFor(() => expect(platform.wakeLock.held).toBe(true));
    expect(requests).toEqual(["visible", "visible"]);
  });

  it("leaves the app in the background where it pauses again before the page shows", async () => {
    const platform = await createNativePlatformServices(environment());
    const { calls, listener } = recorder();
    platform.lifecycle.watch(listener);
    emit("pause");
    page.set("hidden");
    emit("appStateChange", { isActive: true });
    emit("pause");
    page.set("visible");
    expect(calls).toEqual(["background"]);

    emit("resume");
    expect(calls).toEqual(["background", "foreground"]);
  });

  it("goes to the background where the page is hidden while the app is active", async () => {
    const platform = await createNativePlatformServices(environment());
    const { calls, listener } = recorder();
    platform.lifecycle.watch(listener);
    page.set("hidden");
    emit("pause");
    expect(calls).toEqual(["background"]);
  });

  it("stops telling a watch once it stops, and a watch stopped by another is not told", async () => {
    const platform = await createNativePlatformServices(environment());
    const first = recorder();
    const second = recorder();
    let stopSecond: () => void = () => undefined;
    const stopFirst = platform.lifecycle.watch({
      background: () => {
        first.listener.background();
        stopSecond();
      },
      foreground: first.listener.foreground,
    });
    stopSecond = platform.lifecycle.watch(second.listener);

    emit("pause");
    expect(first.calls).toEqual(["background"]);
    expect(second.calls).toEqual([]);

    stopFirst();
    emit("resume");
    expect(first.calls).toEqual(["background"]);
  });
});

describe("the native back (#296)", () => {
  it("asks the app's handlers, newest first, and leaves the app where none takes it", async () => {
    const historyBack = vi.fn();
    const platform = await createNativePlatformServices({ ...environment(), historyBack });
    const asked: string[] = [];
    const removeOld = platform.backNavigation.onBack(() => {
      asked.push("old");
      return true;
    });
    const removeNew = platform.backNavigation.onBack(() => {
      asked.push("new");
      return false;
    });

    emit("backButton", { canGoBack: false });
    expect(asked).toEqual(["new", "old"]);
    expect(plugin.App.exitApp).not.toHaveBeenCalled();

    removeOld();
    removeNew();
    emit("backButton", { canGoBack: false });
    expect(asked).toEqual(["new", "old"]);
    expect(plugin.App.exitApp).toHaveBeenCalledTimes(1);
    expect(historyBack).not.toHaveBeenCalled();
  });

  it("walks the WebView's history back where it has some and no handler takes the back", async () => {
    const historyBack = vi.fn();
    const platform = await createNativePlatformServices({ ...environment(), historyBack });
    emit("backButton", { canGoBack: true });
    expect(historyBack).toHaveBeenCalledTimes(1);
    expect(plugin.App.exitApp).not.toHaveBeenCalled();

    platform.backNavigation.onBack(() => true);
    emit("backButton", { canGoBack: true });
    expect(historyBack).toHaveBeenCalledTimes(1);
  });

  it("logs, never throws, where the plugin refuses to leave", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    plugin.App.exitApp.mockRejectedValueOnce(new Error("refused"));
    await createNativePlatformServices(environment());
    expect(() => emit("backButton", { canGoBack: false })).not.toThrow();
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    error.mockRestore();
  });
});

describe("the native services (#294)", () => {
  it("keep the browser's wake lock, and keep the store in Preferences, not the WebView's storage", async () => {
    const services = browser();
    const platform = await createNativePlatformServices({ ...environment(), browser: services });
    expect(platform.wakeLock).toBe(services.wakeLock);
    expect(platform.backNavigation).toBeInstanceOf(BackHandlerStack);
    expect(platform.store).not.toBe(services.store);
    await platform.store.set("k", "v");
    expect(preferences.values.get("k")).toBe("v");
    expect(await services.store.get("k")).toBeNull();
    await platform.store.remove("k");
    expect(preferences.calls.slice(-2)).toEqual(["set k", "remove k"]);
  });

  it("copy what the WebView's storage held into Preferences before the app is handed them", async () => {
    const platform = await createNativePlatformServices({
      ...environment(),
      webStorage: webStorage({ [SAVE_GAME_STORAGE_KEY]: "save", "diving-simulator.locale": "de" }),
    });
    expect(await platform.store.get(SAVE_GAME_STORAGE_KEY)).toBe("save");
    expect(await platform.store.get("diving-simulator.locale")).toBe("de");
    expect(preferences.values.get(WEB_STORAGE_MIGRATED_KEY)).toBe("1");
  });

  it("come up on Preferences where the copy fails, logged, and copy at the next start", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const blocked = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    const platform = await createNativePlatformServices({ ...environment(), webStorage: blocked });
    expect(error).toHaveBeenCalledTimes(1);
    expect(preferences.values.has(WEB_STORAGE_MIGRATED_KEY)).toBe(false);
    await platform.dispose();
    error.mockRestore();

    const next = await createNativePlatformServices({
      ...environment(),
      webStorage: webStorage({ [SAVE_GAME_STORAGE_KEY]: "save" }),
    });
    expect(await next.store.get(SAVE_GAME_STORAGE_KEY)).toBe("save");
  });

  it("remove every listener they added to the plugin and the page", async () => {
    const platform = await createNativePlatformServices(environment());
    expect([...plugin.listeners.keys()].sort()).toEqual([
      "appStateChange",
      "backButton",
      "pause",
      "resume",
    ]);
    expect(listenerCount()).toBe(4);
    expect(page.listeners.size).toBe(1);
    const { calls, listener } = recorder();
    platform.lifecycle.watch(listener);

    await platform.dispose();
    expect(listenerCount()).toBe(0);
    expect(page.listeners.size).toBe(0);
    emit("pause");
    emit("backButton", { canGoBack: false });
    expect(calls).toEqual([]);
    expect(plugin.App.exitApp).not.toHaveBeenCalled();
  });
});

describe("the save on Android's pause (#137 A5b)", () => {
  const gradientFactors = { lowPercent: 30, highPercent: 70 };

  /**
   * The app over the native services as `wreck-app.ts` assembles it: one
   * `serialStore`, one repository, and the background's save made in
   * `background()`. Preferences answer only when the test says.
   */
  async function app() {
    const platform = await createNativePlatformServices(environment());
    const repository = new LocalSaveRepository(serialStore(platform.store));
    const saves: ReturnType<LocalSaveRepository["save"]>[] = [];
    platform.lifecycle.watch({
      background: () => saves.push(repository.save(createInitialDiveState(42), gradientFactors)),
      foreground: () => undefined,
    });
    preferences.calls.length = 0;
    preferences.control.held = true;
    return { repository, saves };
  }

  it("hands the background's save to Preferences inside the pause listener, and settles with its answer", async () => {
    const { saves } = await app();
    emit("pause");
    expect(preferences.calls).toEqual([`set ${SAVE_GAME_STORAGE_KEY}`]);
    let settled = false;
    void saves[0]!.then(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    preferences.answer();
    const { saveGame, persisted } = await saves[0]!;
    expect(persisted).toBe(true);
    expect(preferences.values.get(SAVE_GAME_STORAGE_KEY)).toBe(encodeSaveGame(saveGame));
  });

  it("hands it over as soon as the write before it is answered, in the background", async () => {
    const { repository, saves } = await app();
    const autosave = repository.save(createInitialDiveState(7), gradientFactors);
    emit("pause");
    expect(preferences.calls).toEqual([`set ${SAVE_GAME_STORAGE_KEY}`]);
    preferences.answer();
    await autosave;
    await vi.waitFor(() => expect(preferences.calls).toHaveLength(2));
    preferences.answer();
    const { saveGame, persisted } = await saves[0]!;
    expect(persisted).toBe(true);
    expect(preferences.values.get(SAVE_GAME_STORAGE_KEY)).toBe(encodeSaveGame(saveGame));
  });

  it("reports a save Preferences refuses as not persisted, so the app can say so (#282)", async () => {
    const { saves } = await app();
    preferences.control.refuse = true;
    emit("pause");
    preferences.answer();
    await expect(saves[0]).resolves.toMatchObject({ persisted: false, cleared: false });
    expect(preferences.values.has(SAVE_GAME_STORAGE_KEY)).toBe(false);
  });
});

describe("createPlatformServices (#294)", () => {
  beforeEach(() => {
    // The browser's services read the page's document, and the native ones
    // the WebView's storage, where none is given.
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", { localStorage: webStorage()() });
  });

  it("assembles the browser's services off Capacitor, and loads nothing native", async () => {
    const loadNative = vi.fn();
    const platform = await createPlatformServices({ loadNative });
    expect(platform.backNavigation).toBe(BROWSER_BACK_NAVIGATION);
    expect(loadNative).not.toHaveBeenCalled();
    expect(plugin.App.addListener).not.toHaveBeenCalled();
  });

  it("assembles the native services under Capacitor", async () => {
    capacitor.native = true;
    const platform = await createPlatformServices();
    expect(platform.backNavigation).toBeInstanceOf(BackHandlerStack);
    expect(plugin.listeners.get("backButton")?.size).toBe(1);
    expect(plugin.App.getState).toHaveBeenCalledTimes(1);
  });
});

describe("bootstrap.ts (#294)", () => {
  const renderWreckApplication = vi.fn(async () => undefined);

  beforeEach(() => {
    vi.resetModules();
    renderWreckApplication.mockClear();
    vi.doMock("../../src/app/wreck-app", () => ({ renderWreckApplication }));
    // Development builds probe the planner worker as they start; Node has none.
    vi.doMock("../../src/app/planner-worker-client", () => ({
      PlannerWorkerClient: class {
        forecast = () => new Promise(() => undefined);
        dispose = () => undefined;
      },
    }));
    vi.stubGlobal("window", { localStorage: webStorage()() });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      querySelector: () => ({}),
    });
  });

  afterEach(() => {
    vi.doUnmock("../../src/app/wreck-app");
    vi.doUnmock("../../src/app/planner-worker-client");
  });

  /** The services bootstrap.ts hands the app, and the modules it loaded them from. */
  async function bootstrap() {
    await import("../../src/app/bootstrap");
    await vi.waitFor(() => expect(renderWreckApplication).toHaveBeenCalledTimes(1));
    return {
      platform: (renderWreckApplication.mock.calls[0] as unknown[])[1] as PlatformServices,
      // The module registry was reset, so the classes to compare with are its.
      browserModule: await import("../../src/platform/browser-platform"),
      backModule: await import("../../src/platform/back-handlers"),
    };
  }

  it("hands the app the browser's services in a browser", async () => {
    const { platform, browserModule } = await bootstrap();
    expect(platform.backNavigation).toBe(browserModule.BROWSER_BACK_NAVIGATION);
    expect(plugin.App.addListener).not.toHaveBeenCalled();
  });

  it("hands the app the native services under Capacitor", async () => {
    capacitor.native = true;
    const { platform, backModule } = await bootstrap();
    expect(platform.backNavigation).toBeInstanceOf(backModule.BackHandlerStack);
    expect(plugin.listeners.get("backButton")?.size).toBe(1);
  });
});
