// The gas-information overlay (#163): legacy's `I` pages, as DOM.
//
// src/renderer.js drawDiveComputer replaces the dive computer's boxes with a
// page while infoPageMode > 0. Here the page is a panel beside the HUD, so
// the depth, time and NDL stay visible while it is open. The panel is a
// labelled region, not a dialog: the dive keeps running, nothing is modal,
// and focus stays where it was.
import type { PlannerSettings } from "../planner/dive-planner";
import type {
  PresentationState,
  PresentationTank,
} from "../presentation/presentation-state";
import {
  DIVE_COMPUTER_LOCALE,
  diveComputerText,
  translate,
  type SupportedLocale,
} from "./i18n/catalog";
import {
  formatDepth,
  formatGasFraction,
  formatPartialPressure,
  formatPercent,
  formatPressure,
  formatVolume,
  formatWholeMinutes,
} from "./i18n/formatters";
import {
  cylinderIndicesForPage,
  cnsSeverity,
  cylinderSeverity,
  displayedNdlMinutes,
  displayedTtsMinutes,
  gradientFactorSeverity,
  mValueRatioSeverity,
  ndlSeverity,
  po2Severity,
  scrubberSeverity,
  type GasInfoPage,
  type Severity,
} from "./gas-info-pages";
import { selectLoopRowDanger } from "./loop-danger";

export interface GasInfoElements {
  readonly panel: HTMLElement;
  readonly heading: HTMLElement;
  readonly body: HTMLElement;
  readonly toggle: HTMLButtonElement;
}

const PANEL_ID = "wreck-gas-info";

export function createGasInfo(locale: SupportedLocale): GasInfoElements {
  const panel = document.createElement("section");
  panel.className = "gas-info";
  panel.id = PANEL_ID;
  panel.dataset.gasInfo = "true";
  panel.hidden = true;
  panel.setAttribute("aria-labelledby", `${PANEL_ID}-heading`);
  // It scrolls where the screen is short (a phone upright, 568x320 held
  // sideways), and nothing in it takes focus, so it is in the tab order
  // itself, as the instructor panel is (#339): a keyboard reaches it and
  // scrolls it with PageUp/PageDown, Home and End (#348; WCAG 2.1.1).
  panel.tabIndex = 0;
  // The pages are the dive computer's, which reads English in every locale
  // (#232); the button that opens them is a control and keeps the page's.
  panel.lang = DIVE_COMPUTER_LOCALE;
  const heading = document.createElement("h2");
  heading.id = `${PANEL_ID}-heading`;
  heading.className = "gas-info-heading";
  const body = document.createElement("div");
  body.className = "gas-info-body";
  panel.append(heading, body);

  // The I key's button. Hidden where I means nothing (a recreational or a
  // failed dive), as legacy hides touch-gas-info outside tec and CCR.
  const toggle = document.createElement("button");
  toggle.type = "button";
  // Its own class: the mute button is located by .audio-control, and the
  // two share only the size rule in the stylesheet.
  toggle.className = "gas-info-control";
  toggle.dataset.gasInfoToggle = "true";
  toggle.hidden = true;
  toggle.setAttribute("aria-label", translate(locale, "wreck.gasInfo.open"));
  toggle.setAttribute("aria-keyshortcuts", "I");
  toggle.setAttribute("aria-controls", PANEL_ID);
  toggle.setAttribute("aria-expanded", "false");
  toggle.textContent = translate(locale, "wreck.symbol.gasInfo");
  return { panel, heading, body, toggle };
}

interface Row {
  readonly label: string;
  readonly value: string;
  readonly severity?: Severity;
}

type Block =
  | { readonly kind: "rows"; readonly title?: string; readonly active?: boolean; readonly rows: readonly Row[] }
  | { readonly kind: "tissues"; readonly caption: string; readonly bars: readonly TissueBar[] };

interface TissueBar {
  readonly ratio: number;
  readonly label: string;
  readonly severity: Severity;
  readonly marker: string;
}

/**
 * Brings the panel in line with the page and the dive state. Rebuilds the
 * body only when what it would show has changed: the tissues move every
 * step, so that is about once a second, and the body holds nothing
 * focusable that a rebuild could throw away.
 */
export function syncGasInfo(
  elements: GasInfoElements,
  page: GasInfoPage | null,
  available: boolean,
  presentation: Readonly<PresentationState>,
  settings: Readonly<PlannerSettings>,
): void {
  // The pages' words and numbers both, as the HUD's (#232).
  const locale = DIVE_COMPUTER_LOCALE;
  elements.toggle.hidden = !available;
  elements.toggle.setAttribute("aria-expanded", String(page !== null));
  elements.panel.hidden = page === null;
  if (page === null) {
    return;
  }

  const heading = `${diveComputerText("diveComputer.info.heading")} · ${pageTitle(page, presentation)}`;
  if (elements.heading.textContent !== heading) {
    elements.heading.textContent = heading;
  }
  elements.panel.dataset.page = page;

  const blocks = buildBlocks(page, presentation, settings, locale);
  const key = JSON.stringify(blocks);
  if (elements.body.dataset.renderKey === key) {
    return;
  }
  elements.body.dataset.renderKey = key;
  elements.body.replaceChildren(...blocks.map((block) => renderBlock(block, locale)));
}

function pageTitle(
  page: GasInfoPage,
  presentation: Readonly<PresentationState>,
): string {
  switch (page) {
    case "cylinders-1":
    case "cylinders-2": {
      const indices = cylinderIndicesForPage(page, presentation.tanks.length);
      return diveComputerText("diveComputer.info.page.cylinders")
        .replace("{from}", String((indices[0] ?? 0) + 1))
        .replace("{to}", String((indices.at(-1) ?? 0) + 1));
    }
    case "tissues":
      return diveComputerText("diveComputer.info.page.tissues");
    case "deco":
      return diveComputerText("diveComputer.info.page.deco");
    case "loop":
      return diveComputerText("diveComputer.info.page.loop");
  }
}

/** The page's blocks, exported for the unit tests (#244). */
export function buildBlocks(
  page: GasInfoPage,
  presentation: Readonly<PresentationState>,
  settings: Readonly<PlannerSettings>,
  locale: SupportedLocale,
): readonly Block[] {
  const t = diveComputerText;
  const unavailable = translate(locale, "wreck.value.unavailable");
  switch (page) {
    case "cylinders-1":
    case "cylinders-2":
      return cylinderIndicesForPage(page, presentation.tanks.length)
        .map((index) => presentation.tanks[index])
        .filter((tank): tank is PresentationTank => tank !== undefined)
        .map((tank) => cylinderBlock(tank, locale));
    case "tissues":
      return [
        {
          kind: "tissues",
          caption: t("diveComputer.info.tissues.caption"),
          bars: presentation.saturation.mValueRatios.map((ratio, index) => ({
            // Legacy clamps the bar to 0..1.2 and colours it danger at 1.0.
            ratio: Math.max(0, Math.min(1.2, ratio)),
            severity: mValueRatioSeverity(ratio),
            label: t("diveComputer.info.tissues.compartment")
              .replace("{n}", String(index + 1))
              .replace("{ratio}", formatPercent(Math.max(0, ratio), locale)),
            // Legacy labels compartments 1, 4, 8, 12 and 16 under the bars.
            marker: [0, 3, 7, 11, 15].includes(index) ? String(index + 1) : "",
          })),
        },
      ];
    case "deco": {
      const { planner, saturation } = presentation;
      // Legacy draws CNS rounded to a whole percent (#186).
      const cnsRounded = Math.round(presentation.cnsPercent);
      const po2 = presentation.breathingPo2Bar;
      return [
        {
          kind: "rows",
          rows: [
            {
              label: t("diveComputer.info.deco.gf99"),
              value: formatPercent(saturation.gf99Percent / 100, locale),
              severity: gradientFactorSeverity(saturation.gf99Percent),
            },
            {
              label: t("diveComputer.info.deco.surfaceGf"),
              value: formatPercent(saturation.surfaceGfPercent / 100, locale),
              severity: gradientFactorSeverity(saturation.surfaceGfPercent),
            },
            {
              label: t("diveComputer.info.deco.cns"),
              value: formatPercent(cnsRounded / 100, locale),
              severity: cnsSeverity(cnsRounded),
            },
            {
              label: t("diveComputer.info.deco.ceiling"),
              value: planner ? formatDepth(planner.ceilingM, locale) : unavailable,
              // Legacy draws a ceiling above the surface in its warn tone.
              severity: planner && planner.ceilingM > 0 ? "warning" : "normal",
            },
            {
              label: t("diveComputer.info.deco.gfLow"),
              value: formatPercent(settings.gfLowPercent / 100, locale),
            },
            {
              label: t("diveComputer.info.deco.gfHigh"),
              value: formatPercent(settings.gfHighPercent / 100, locale),
            },
            {
              label: t("diveComputer.info.deco.tts"),
              value:
                planner && displayedTtsMinutes(planner.ttsMin) !== null
                  ? formatWholeMinutes(planner.ttsMin * 60, locale)
                  : unavailable,
              severity:
                planner && displayedTtsMinutes(planner.ttsMin) !== null
                  ? "warning"
                  : "normal",
            },
            // The NDL of this tick, as the HUD's row (#244): legacy's page 4
            // and its hero readout both draw frameCalc.ndl (src/renderer.js
            // 7885, 8165-8171, 8775-8780), so they always agree.
            {
              label: t("diveComputer.info.deco.ndl"),
              value: ndlText(presentation.ndlMin, locale, unavailable),
              severity:
                presentation.ndlMin !== null &&
                displayedNdlMinutes(presentation.ndlMin) !== null
                  ? ndlSeverity(presentation.ndlMin)
                  : "normal",
            },
            {
              label: t("diveComputer.info.deco.po2"),
              value: formatPartialPressure(po2, locale),
              severity: po2Severity(po2),
            },
          ],
        },
      ];
    }
    case "loop": {
      const { ccr } = presentation;
      if (!ccr) {
        return [];
      }
      const danger = selectLoopRowDanger(ccr);
      return [
        {
          kind: "rows",
          rows: [
            { label: t("diveComputer.setpoint"), value: formatPartialPressure(ccr.targetPo2Bar, locale) },
            {
              label: t("diveComputer.loopPo2"),
              value: formatPartialPressure(ccr.actualPo2Bar, locale),
              // Legacy's page uses po2Color's bands for this row, danger
              // outside 0.16..1.6, not the HUD row's 0.18.
              severity: po2Severity(ccr.actualPo2Bar),
            },
            {
              label: t("diveComputer.info.loop.mode"),
              value: t(ccr.onBailout ? "diveComputer.info.loop.onBailout" : "diveComputer.info.loop.onLoop"),
              // Legacy draws BAIL in its danger tone.
              severity: ccr.onBailout ? "danger" : "normal",
            },
            {
              label: t("diveComputer.oxygenCylinder"),
              value: formatPressure(Math.round(ccr.oxygenCylinderPressureBar), locale),
              severity: danger.oxygenCylinder ? "danger" : "normal",
            },
            {
              label: t("diveComputer.info.loop.oxygenVolume"),
              value: formatVolume(ccr.oxygenCylinderVolumeL, locale),
            },
            {
              label: t("diveComputer.diluentCylinder"),
              value: formatPressure(Math.round(ccr.diluentCylinderPressureBar), locale),
              severity: danger.diluentCylinder ? "danger" : "normal",
            },
            {
              label: t("diveComputer.info.loop.diluentVolume"),
              value: formatVolume(ccr.diluentCylinderVolumeL, locale),
            },
            { label: t("diveComputer.info.loop.diluentMix"), value: mixText(ccr.diluent, locale) },
            {
              label: t("diveComputer.scrubber"),
              value: formatWholeMinutes(ccr.scrubberRemainingS, locale),
              severity: scrubberSeverity(Math.round(ccr.scrubberRemainingS / 60)),
            },
          ],
        },
      ];
    }
  }
}

function cylinderBlock(tank: PresentationTank, locale: SupportedLocale): Block {
  const t = diveComputerText;
  const pressureBar = Math.round(tank.pressureBar);
  return {
    kind: "rows",
    title: t("diveComputer.info.cylinder.title").replace("{n}", String(tank.index + 1)),
    active: tank.active,
    rows: [
      { label: t("diveComputer.info.cylinder.mix"), value: mixText(tank.gas, locale) },
      {
        label: t("diveComputer.info.cylinder.pressure"),
        value: formatPressure(pressureBar, locale),
        severity: cylinderSeverity(pressureBar),
      },
      {
        label: t("diveComputer.info.cylinder.mod"),
        value:
          tank.modM === null
            ? translate(locale, "wreck.value.unavailable")
            : formatDepth(tank.modM, locale),
      },
    ],
  };
}

/**
 * The NDL as legacy draws it, on the decompression page and in the HUD
 * (src/renderer.js `ndl >= 999 ? '---' : ndl > 99 ? '99' : ndl`): the
 * unavailable mark for the 999 "no limit" sentinel, otherwise whole minutes
 * up to 99.
 */
export function ndlText(
  ndlMin: number | null,
  locale: SupportedLocale,
  unavailable: string,
): string {
  const shown = ndlMin === null ? null : displayedNdlMinutes(ndlMin);
  return shown === null ? unavailable : formatWholeMinutes(shown * 60, locale);
}

/**
 * The value as displayed: the ⚠ prefix for danger, as legacy's
 * hudDangerPrefix(); for caution and warning a hidden word, so assistive
 * technology hears what the tint shows.
 */
function appendValue(
  target: HTMLElement,
  text: string,
  severity: Severity,
  locale: SupportedLocale,
): void {
  if (severity === "normal") {
    target.textContent = text;
    return;
  }
  target.dataset.severity = severity;
  if (severity === "danger") {
    target.textContent = `${translate(locale, "wreck.symbol.warning")} ${text}`;
    return;
  }
  const word = document.createElement("span");
  word.className = "visually-hidden";
  word.textContent = diveComputerText(
    severity === "warning"
      ? "diveComputer.info.severity.warning"
      : "diveComputer.info.severity.caution",
  );
  target.append(document.createTextNode(text), word);
}

function mixText(
  gas: { readonly oxygenFraction: number; readonly heliumFraction: number },
  locale: SupportedLocale,
): string {
  return diveComputerText("diveComputer.info.cylinder.mixValue")
    .replace("{o2}", formatGasFraction(gas.oxygenFraction, locale))
    .replace("{he}", formatGasFraction(gas.heliumFraction, locale));
}

function renderBlock(block: Block, locale: SupportedLocale): HTMLElement {
  const warning = translate(locale, "wreck.symbol.warning");
  if (block.kind === "tissues") {
    const wrapper = document.createElement("div");
    wrapper.className = "gas-info-tissues";
    const caption = document.createElement("p");
    caption.className = "gas-info-caption";
    caption.textContent = block.caption;
    const list = document.createElement("ol");
    list.className = "gas-info-bars";
    for (const bar of block.bars) {
      const item = document.createElement("li");
      if (bar.severity !== "normal") {
        item.dataset.severity = bar.severity;
      }
      item.style.setProperty("--ratio", String(bar.ratio / 1.2));
      const fill = document.createElement("span");
      fill.className = "gas-info-bar";
      fill.setAttribute("aria-hidden", "true");
      const marker = document.createElement("span");
      marker.className = "gas-info-bar-marker";
      marker.setAttribute("aria-hidden", "true");
      marker.textContent = bar.marker;
      // The bar's meaning in words, for AT and for anyone who cannot read
      // the colour; ⚠ on a compartment past its M-value.
      const text = document.createElement("span");
      text.className = "visually-hidden";
      text.textContent =
        bar.severity === "danger" ? `${warning} ${bar.label}` : bar.label;
      item.append(fill, marker, text);
      list.append(item);
    }
    wrapper.append(caption, list);
    return wrapper;
  }

  const wrapper = document.createElement("div");
  wrapper.className = "gas-info-block";
  if (block.active) {
    wrapper.dataset.active = "true";
  }
  if (block.title) {
    const title = document.createElement("h3");
    title.className = "gas-info-block-title";
    title.textContent = block.active
      ? `${block.title} · ${diveComputerText("diveComputer.info.cylinder.active")}`
      : block.title;
    wrapper.append(title);
  }
  const list = document.createElement("dl");
  for (const row of block.rows) {
    const group = document.createElement("div");
    const term = document.createElement("dt");
    term.textContent = row.label;
    const value = document.createElement("dd");
    appendValue(value, row.value, row.severity ?? "normal", locale);
    group.append(term, value);
    list.append(group);
  }
  wrapper.append(list);
  return wrapper;
}
