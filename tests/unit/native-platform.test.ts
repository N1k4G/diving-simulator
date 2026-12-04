import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BackHandlerStack } from "../../src/platform/back-handlers";
import {
  BROWSER_BACK_NAVIGATION,
  createBrowserPlatformServices,
  type KeyValueStore,
} from "../../src/platform/browser-platform";
import { createPlatformServices } from "../../src/platform/create-platform-services";
import { createNativePlatformServices } from "../../src/platform/native-platform";
import type { PlatformServices } from "../../src/platform/platform-services";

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

vi.mock("@capacitor/app", () => ({ App: plugin.App }));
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

const fakeDocument = {
  visibilityState: "visible" as DocumentVisibilityState,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};

function browser(): PlatformServices {
  const storage = new MemoryStore();
  return createBrowserPlatformServices({
    storage: () => storage,
    document: fakeDocument,
    wakeLock: null,
  });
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

beforeEach(() => {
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
    const platform = await createNativePlatformServices({ browser: browser() });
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
    const platform = await createNativePlatformServices({ browser: browser() });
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
    const pending = createNativePlatformServices({ browser: browser() });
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
    const platform = await createNativePlatformServices({ browser: browser() });
    expect(platform.lifecycle.inForeground).toBe(true);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it("stops telling a watch once it stops, and a watch stopped by another is not told", async () => {
    const platform = await createNativePlatformServices({ browser: browser() });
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
    const platform = await createNativePlatformServices({ browser: browser(), historyBack });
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
    const platform = await createNativePlatformServices({ browser: browser(), historyBack });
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
    await createNativePlatformServices({ browser: browser() });
    expect(() => emit("backButton", { canGoBack: false })).not.toThrow();
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    error.mockRestore();
  });
});

describe("the native services (#294)", () => {
  it("keep the browser's store and wake lock", async () => {
    const services = browser();
    const platform = await createNativePlatformServices({ browser: services });
    expect(platform.store).toBe(services.store);
    expect(platform.wakeLock).toBe(services.wakeLock);
    expect(platform.backNavigation).toBeInstanceOf(BackHandlerStack);
  });

  it("remove every listener they added to the plugin", async () => {
    const platform = await createNativePlatformServices({ browser: browser() });
    expect([...plugin.listeners.keys()].sort()).toEqual([
      "appStateChange",
      "backButton",
      "pause",
      "resume",
    ]);
    expect(listenerCount()).toBe(4);
    const { calls, listener } = recorder();
    platform.lifecycle.watch(listener);

    await platform.dispose();
    expect(listenerCount()).toBe(0);
    emit("pause");
    emit("backButton", { canGoBack: false });
    expect(calls).toEqual([]);
    expect(plugin.App.exitApp).not.toHaveBeenCalled();
  });
});

describe("createPlatformServices (#294)", () => {
  beforeEach(() => {
    // The browser's services read the page's document where none is given.
    vi.stubGlobal("document", fakeDocument);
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
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", { ...fakeDocument, querySelector: () => ({}) });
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
