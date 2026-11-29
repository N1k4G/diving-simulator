import { afterEach, describe, expect, it, vi } from "vitest";

import { WebAudioService } from "./audio-service";

describe("WebAudioService without Web Audio (#319)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A browser with no AudioContext, as `new AudioContext()` there throws. */
  const noWebAudio = () => {
    const createContext = vi.fn((): AudioContext => {
      throw new ReferenceError("Can't find variable: AudioContext");
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    return { createContext, audio: new WebAudioService(createContext) };
  };

  it("resumes to nothing rather than failing, so the dive's start goes on", async () => {
    const { audio } = noWebAudio();
    await expect(audio.resume()).resolves.toBeUndefined();
    await expect(audio.suspend()).resolves.toBeUndefined();
  });

  it("plays and updates silently, every frame, and tries for a context once", async () => {
    const { audio, createContext } = noWebAudio();
    await audio.resume();
    expect(() => {
      audio.play("alert.warning");
      for (let frame = 0; frame < 120; frame += 1) {
        audio.update({ elapsedRealS: frame * 0.1, warningActive: true });
      }
      audio.setMuted(true);
      audio.setMuted(false);
      audio.destroy();
    }).not.toThrow();
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });
});
