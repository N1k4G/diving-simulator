import { describe, expect, it } from "vitest";

import { HUD_TEXT_SCALE_CAP, hudScaleFactors, viewportFactors } from "./hud-text-scale";

// The HUD's factors under large text (#169): 1 and 1 wherever the HUD's
// styles are to be what they were, the font held at 130 % above it, and the
// width grown with a text multiplier up to 130 %.
describe("hudScaleFactors", () => {
  it("leaves the HUD as it is at 100 % and with a root font size up to 130 %", () => {
    for (const scale of [1, 1.15, 1.3]) {
      expect(hudScaleFactors(scale, scale)).toEqual({ font: 1, width: 1 });
    }
    // The probe's measure is a little off the step.
    expect(hudScaleFactors(1.304, 1.3)).toEqual({ font: 1, width: 1 });
    expect(hudScaleFactors(0.996, 1)).toEqual({ font: 1, width: 1 });
  });

  it("grows the width with a text multiplier up to 130 %, the font as it is", () => {
    expect(hudScaleFactors(1.15, 1)).toEqual({ font: 1, width: 1.15 });
    expect(hudScaleFactors(1.3, 1)).toEqual({ font: 1, width: 1.3 });
  });

  it("holds the font and the width at 130 % above it, in either model", () => {
    for (const scale of [1.5, 1.75, 2]) {
      const text = hudScaleFactors(scale, 1);
      expect(text.font * scale).toBeCloseTo(HUD_TEXT_SCALE_CAP, 10);
      expect(text.width).toBeCloseTo(HUD_TEXT_SCALE_CAP, 10);
      // A root font size grows every rem, and --hud-rem stops them at 130 %.
      const root = hudScaleFactors(scale, scale);
      expect(root.font * scale).toBeCloseTo(HUD_TEXT_SCALE_CAP, 10);
      expect(root.width).toBe(1);
    }
  });

  it("takes both at once: the width grows by what the root leaves to 130 %", () => {
    const factors = hudScaleFactors(1.2 * 1.15, 1.2);
    expect(factors.font * 1.2 * 1.15).toBeCloseTo(HUD_TEXT_SCALE_CAP, 10);
    expect(1.2 * factors.width).toBeCloseTo(HUD_TEXT_SCALE_CAP, 10);
  });

  it("does not shrink the HUD for smaller text", () => {
    expect(hudScaleFactors(0.85, 1)).toEqual({ font: 1, width: 1 });
    expect(hudScaleFactors(0.85, 0.85)).toEqual({ font: 1, width: 1 });
  });
});

// A font size in viewport units (the title's 3vw) under large text (#169): a
// root font size does not reach it, a text multiplier scales it. Its factor
// holds what the multiplier makes of it at 130 %, and its hold undoes the
// multiplier; both 1 wherever the size is to be what it was.
describe("viewportFactors", () => {
  it("leaves it as it is at 100 %, up to 130 % and under a root font size alone", () => {
    for (const scale of [1, 1.15, 1.3]) {
      expect(viewportFactors(scale, 1).capped).toBe(1);
      expect(viewportFactors(scale, scale)).toEqual({ capped: 1, held: 1 });
    }
    for (const scale of [1.5, 2]) expect(viewportFactors(scale, scale)).toEqual({ capped: 1, held: 1 });
    expect(viewportFactors(1.304, 1)).toEqual({ capped: 1, held: 1 / 1.304 });
    expect(viewportFactors(1.1 * 1.1, 1.1).capped).toBe(1);
  });

  it("holds a text multiplier's share at 130 % above it", () => {
    for (const scale of [1.5, 1.75, 2]) {
      const { capped, held } = viewportFactors(scale, 1);
      expect(capped * scale).toBeCloseTo(HUD_TEXT_SCALE_CAP, 10);
      expect(held * scale).toBeCloseTo(1, 10);
    }
  });

  it("takes both at once: the multiplier grows it by what the root leaves to 130 %, as the HUD's width", () => {
    const { capped, held } = viewportFactors(1.2 * 1.5, 1.2);
    expect(capped * 1.5).toBeCloseTo(hudScaleFactors(1.2 * 1.5, 1.2).width, 10);
    expect(held * 1.5).toBeCloseTo(1, 10);
  });
});
