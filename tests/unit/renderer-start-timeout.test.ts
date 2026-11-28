import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  RENDERER_START_TIMEOUT_MS,
  RendererStartTimeoutError,
  settleWithin,
} from "../../src/render/start-timeout";

// #319: a renderer start that never settles, a chunk that never arrives or a
// driver that never answers, would leave the player on an empty dive shell
// with no error. The renderer's start times out into the start error. (The
// hang #319 reported was the sound's, src/app/wreck-app.ts; this is the
// safeguard for the renderer's own.)

/** The fake Pixi apps, in the order they were made. */
const apps: FakeApplication[] = [];
let nextInit: () => Promise<void> = () => new Promise<void>(() => undefined);

class FakeApplication {
  readonly destroy = vi.fn();
  readonly init = vi.fn(() => nextInit());
  readonly canvas = { className: "", setAttribute: vi.fn() };
  constructor() {
    apps.push(this);
  }
}

class FakeDisplayObject {
  addChild(): void {}
}

vi.mock("pixi.js", () => ({
  Application: FakeApplication,
  CanvasSource: FakeDisplayObject,
  Container: FakeDisplayObject,
  FillGradient: FakeDisplayObject,
  Graphics: FakeDisplayObject,
  Sprite: FakeDisplayObject,
  Texture: { EMPTY: {} },
}));

const { PixiWreckRenderer } = await import("../../src/render/pixi-renderer");

function fakeHost(): HTMLElement & { dataset: Record<string, string> } {
  return {
    dataset: {},
    replaceChildren: vi.fn(),
  } as unknown as HTMLElement & { dataset: Record<string, string> };
}

describe("the renderer's start timeout (#319)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    apps.length = 0;
    vi.stubGlobal("window", { devicePixelRatio: 1 });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    nextInit = () => new Promise<void>(() => undefined);
  });

  it("is fifteen seconds unless a test shortens it", () => {
    expect(RENDERER_START_TIMEOUT_MS).toBe(15_000);
  });

  it("fails a Pixi start that never settles, and mounts nothing", async () => {
    const renderer = new PixiWreckRenderer();
    const host = fakeHost();
    const mounted = renderer.mount(host);
    const outcome = expect(mounted).rejects.toBeInstanceOf(RendererStartTimeoutError);

    await vi.advanceTimersByTimeAsync(RENDERER_START_TIMEOUT_MS - 1);
    expect(host.dataset.renderer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await outcome;

    expect(host.dataset.renderer).toBeUndefined();
    expect(host.replaceChildren).not.toHaveBeenCalled();
    // Destroying the unmounted renderer, as the dive's teardown does, is safe.
    expect(() => renderer.destroy()).not.toThrow();
  });

  it("takes an injected timeout", async () => {
    const renderer = new PixiWreckRenderer({ startTimeoutMs: 50 });
    const mounted = renderer.mount(fakeHost());
    const outcome = expect(mounted).rejects.toBeInstanceOf(RendererStartTimeoutError);
    await vi.advanceTimersByTimeAsync(50);
    await outcome;
  });

  it("destroys a Pixi app whose start finishes after the timeout, unseen", async () => {
    let finish = (): void => undefined;
    nextInit = () => new Promise<void>((resolve) => {
      finish = resolve;
    });
    const renderer = new PixiWreckRenderer({ startTimeoutMs: 50 });
    const host = fakeHost();
    const mounted = renderer.mount(host);
    const outcome = expect(mounted).rejects.toBeInstanceOf(RendererStartTimeoutError);
    await vi.advanceTimersByTimeAsync(50);
    await outcome;

    const late = apps[0]!;
    expect(late.destroy).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(0);

    expect(late.destroy).toHaveBeenCalledTimes(1);
    expect(late.destroy).toHaveBeenCalledWith({ removeView: true }, { children: true });
    // The late app is never put in the page.
    expect(host.dataset.renderer).toBeUndefined();
    expect(host.replaceChildren).not.toHaveBeenCalled();
  });

  it("refuses a second mount while the first is still starting", async () => {
    const renderer = new PixiWreckRenderer({ startTimeoutMs: 50 });
    const first = renderer.mount(fakeHost());
    const outcome = expect(first).rejects.toBeInstanceOf(RendererStartTimeoutError);
    await expect(renderer.mount(fakeHost())).rejects.toThrow("already mounted");
    expect(apps).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(50);
    await outcome;
  });

  it("passes on a start that fails in time, as it did before", async () => {
    nextInit = () => Promise.reject(new Error("no WebGL"));
    const renderer = new PixiWreckRenderer({ startTimeoutMs: 50 });
    await expect(renderer.mount(fakeHost())).rejects.toThrow("no WebGL");
  });
});

describe("settleWithin", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves with work that finishes in time and leaves no timer behind", async () => {
    const onLate = vi.fn();
    await expect(settleWithin(Promise.resolve(7), 100, onLate)).resolves.toBe(7);
    expect(vi.getTimerCount()).toBe(0);
    expect(onLate).not.toHaveBeenCalled();
  });

  it("drops a failure that comes after the timeout", async () => {
    let fail: (error: Error) => void = () => undefined;
    const work = new Promise<number>((_resolve, reject) => {
      fail = reject;
    });
    const onLate = vi.fn();
    const settled = settleWithin(work, 100, onLate);
    const outcome = expect(settled).rejects.toBeInstanceOf(RendererStartTimeoutError);
    await vi.advanceTimersByTimeAsync(100);
    await outcome;
    fail(new Error("late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(onLate).not.toHaveBeenCalled();
  });
});
