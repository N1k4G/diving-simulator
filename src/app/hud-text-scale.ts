// The dive computer under large text (#169, owner decision 2026-12-08). Up to
// 130 % the HUD scales with the text; above that it keeps the size it has at
// 130 %, as a device's display does (docs/decisions.md, "Text scaling", the
// stated exception to WCAG 1.4.4).
//
// Text reaches the page two ways (tests/helpers/text-zoom.cjs): as a larger
// root font size, which grows every rem with it, or, on Android's WebView, as
// a multiplier on font sizes that leaves rem and px boxes as they are. How the
// WebView applies it on a device is not settled (a text zoom after computed
// values, the text autosizer's font scale, or page zoom), so the scale is not
// read from any of them: it is read from text as drawn. A hidden probe whose
// font size is declared in the style sheet as 1rem is scaled by whichever
// mechanism is at work, as the HUD's own text is; its width against canvas's
// measure of the same string at 16 px is the scale its text is drawn at. The
// root's computed font size against 16 px is the part rem lengths take. Page
// zoom scales the probe and the canvas alike and reads as 1: under it the
// page is a smaller screen, which the layout's own sizes handle.
//
// The result is two factors, written on the shell (diagnostic.css):
// `--hud-font-factor` on the HUD's font sizes, which holds them at their
// size at 130 %, and `--hud-width-factor` on the HUD's width, which grows it
// with a text multiplier up to 130 %, as a root font size grows it by
// itself, so a reading is never wider than its panel; and
// `--hud-viewport-factor`, the same cap for a size in viewport units, which
// only a text multiplier reaches (viewportFactors). Lengths in rem stop at
// 130 % of 16 px in the style sheet (`--hud-rem`). At 100 % and up to 130 %
// of a root font size both factors are 1 and are not written, so the HUD's
// styles are what they were.

/** The largest text scale the HUD follows. */
export const HUD_TEXT_SCALE_CAP = 1.3;

/**
 * Measured scales within this of a step are the step: the probe's width is
 * laid out in 1/64 px, and canvas and layout may round a glyph's advance
 * differently.
 */
const SCALE_TOLERANCE = 0.01;

/** How near, as a share, the measure must be to the computed size to be it. */
const COMPUTED_AGREEMENT = 0.03;

/** Digits, as the HUD's values are, and capitals, for a long enough line. */
const PROBE_TEXT = "0123456789 ABCDEFGHIJ";

/** 16 px: what 1rem is at a browser's default size. */
const DEFAULT_FONT_PX = 16;

export interface HudScaleFactors {
  /** On the HUD's font sizes: 1 up to the cap, cap ÷ the text scale above it. */
  readonly font: number;
  /** On the HUD's width in rem: the text multiplier up to the cap, never under 1. */
  readonly width: number;
}

/**
 * The factors for text drawn at `textScale` (1rem's text against 16 px) with
 * the root's font size at `rootScale` (against 16 px).
 */
export function hudScaleFactors(textScale: number, rootScale: number): HudScaleFactors {
  const font = textScale > HUD_TEXT_SCALE_CAP + SCALE_TOLERANCE ? HUD_TEXT_SCALE_CAP / textScale : 1;
  // The text's own multiplier, beyond what the root gives every rem. A
  // smaller one than 1 leaves the HUD as it is.
  const multiplier = textScale / rootScale;
  if (multiplier <= 1 + SCALE_TOLERANCE) {
    return { font, width: 1 };
  }
  // The rem lengths stop at the cap by themselves (`--hud-rem`), so the
  // width grows by what is left to the cap of the root's part.
  const rootPart = Math.min(rootScale, HUD_TEXT_SCALE_CAP);
  const width = Math.min(rootPart * multiplier, HUD_TEXT_SCALE_CAP) / rootPart;
  return { font, width: width <= 1 + SCALE_TOLERANCE ? 1 : width };
}

export interface ViewportFactors {
  /** On a size in viewport units held at 130 %: the multiplier's share of the cap. */
  readonly capped: number;
  /** On a size in viewport units held at 100 % (the smallest phones): 1 ÷ the multiplier. */
  readonly held: number;
}

/**
 * The factors for a font size in viewport units (the title's 3vw). A root
 * font size does not reach vw, so the rem factors (`--hud-font-factor`,
 * `--wreck-text-hold`) would shrink it under a root model; a text
 * multiplier scales it as it scales every computed size. So it takes the
 * multiplier's part alone: up to the cap it grows as the HUD's width does,
 * by what the root leaves to 130 % (`width`), and held, it is undone. 1 up to
 * 130 % in either model and wherever there is no multiplier.
 */
export function viewportFactors(textScale: number, rootScale: number): ViewportFactors {
  const multiplier = textScale / rootScale;
  if (multiplier <= 1 + SCALE_TOLERANCE) {
    return { capped: 1, held: 1 };
  }
  const rootPart = Math.min(rootScale, HUD_TEXT_SCALE_CAP);
  const capped = Math.min(rootPart * multiplier, HUD_TEXT_SCALE_CAP) / rootPart / multiplier;
  return { capped: Math.abs(capped - 1) <= SCALE_TOLERANCE ? 1 : capped, held: 1 / multiplier };
}

/** The probe: hidden, out of the flow and out of the accessibility tree. */
export function createHudScaleProbe(): HTMLElement {
  const probe = document.createElement("span");
  probe.className = "hud-scale-probe";
  probe.setAttribute("aria-hidden", "true");
  // Not read and not seen: a measure, in no language.
  probe.textContent = PROBE_TEXT;
  return probe;
}

/** The scale the probe's text is drawn at, or null where it cannot be measured. */
export function measureTextScale(probe: HTMLElement): number | null {
  const context = document.createElement("canvas").getContext("2d");
  if (context === null) {
    return null;
  }
  const style = getComputedStyle(probe);
  context.font = `${style.fontWeight} ${DEFAULT_FONT_PX}px ${style.fontFamily}`;
  const reference = context.measureText(probe.textContent ?? "").width;
  const drawn = probe.getBoundingClientRect().width;
  if (!(reference > 0 && drawn > 0)) {
    return null;
  }
  // Glyph advances are not exactly linear in the size, so the measure is a
  // few thousandths off; where the computed font size says the same, it is
  // the exact scale, and the cap lands on the 130 % sizes to the pixel.
  const measured = drawn / reference;
  const computed = Number.parseFloat(style.fontSize) / DEFAULT_FONT_PX;
  return Math.abs(measured - computed) <= COMPUTED_AGREEMENT * computed ? computed : measured;
}

function setFactor(host: HTMLElement, name: string, value: number): void {
  if (value === 1) {
    host.style.removeProperty(name);
  } else {
    host.style.setProperty(name, value.toFixed(4));
  }
}

/**
 * Writes the factors on `host` now and again whenever the probe's size
 * changes, so a changed text setting applies without a reload; returns the
 * disconnect.
 */
export function trackHudTextScale(probe: HTMLElement, host: HTMLElement): () => void {
  const update = () => {
    const textScale = measureTextScale(probe);
    if (textScale === null) {
      return;
    }
    const rootScale = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) / DEFAULT_FONT_PX;
    const root = rootScale > 0 ? rootScale : 1;
    const factors = hudScaleFactors(textScale, root);
    const viewport = viewportFactors(textScale, root);
    setFactor(host, "--hud-font-factor", factors.font);
    setFactor(host, "--hud-width-factor", factors.width);
    setFactor(host, "--hud-viewport-factor", viewport.capped);
    // Under larger text a short phone's rows close up, and on the smallest
    // phones the text around the HUD keeps its size at 100 % (diagnostic.css).
    if (textScale > 1 + SCALE_TOLERANCE) {
      host.style.setProperty("--hud-value-line-height", "1");
      host.style.setProperty("--wreck-text-hold", (1 / textScale).toFixed(4));
      setFactor(host, "--wreck-text-viewport-hold", viewport.held);
      host.dataset.largerText = "";
    } else {
      host.style.removeProperty("--hud-value-line-height");
      host.style.removeProperty("--wreck-text-hold");
      host.style.removeProperty("--wreck-text-viewport-hold");
      delete host.dataset.largerText;
    }
  };
  update();
  if (typeof ResizeObserver === "undefined") {
    return () => {};
  }
  const observer = new ResizeObserver(update);
  observer.observe(probe);
  return () => observer.disconnect();
}

/**
 * Keeps, on `host` as `--wreck-side-floor`, the least top the side may have
 * below the shell's top: under the topbar's name, chips and buttons,
 * and low enough that a warning's bar, which may stand over the HUD panel's
 * top padding as it does at 100 %, ends above the first row. Up to 100 % it
 * is above where the side stands (80 px upright); with larger text the name
 * and the chip grow past it, and the HUD moves down for them rather than
 * have them drawn over its first rows (#169). Written when the topbar's or
 * the warning's size changes; returns the disconnect.
 */
export function trackSideFloor(
  topbar: HTMLElement,
  band: readonly HTMLElement[],
  warning: HTMLElement,
  hud: HTMLElement,
  host: HTMLElement,
): () => void {
  const update = () => {
    const top = host.getBoundingClientRect().top + host.clientTop;
    let floor = 0;
    for (const element of band) {
      for (const box of element.getClientRects()) {
        if (box.width > 1 && box.height > 1) floor = Math.max(floor, box.bottom - top);
      }
    }
    if (!warning.hidden && warning.getClientRects().length > 0) {
      const padding = Number.parseFloat(getComputedStyle(hud).paddingTop) || 0;
      floor = Math.max(floor, warning.getBoundingClientRect().bottom - top - padding);
    }
    host.style.setProperty("--wreck-side-floor", `${Math.ceil(floor)}px`);
  };
  update();
  if (typeof ResizeObserver === "undefined") {
    return () => {};
  }
  const observer = new ResizeObserver(update);
  observer.observe(topbar);
  observer.observe(warning);
  for (const element of band) observer.observe(element);
  return () => observer.disconnect();
}
