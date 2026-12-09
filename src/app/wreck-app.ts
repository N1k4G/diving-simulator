import type {
  PresentationSafetyStop,
  PresentationState,
  RuleOfThirdsPhase,
} from "../presentation/presentation-state";
import { FAST_ASCENT_RATE_MPM } from "../core/dive-model";
import { WebAudioService } from "../audio/audio-service";
import type { DiveState } from "../core/dive-state";
import type { DrillState } from "../core/drills";
import {
  LocalSaveRepository,
  serialStore,
  type PersistentStore,
} from "../save/save-repository";
import type { PlatformServices } from "../platform/platform-services";
import { PersistenceStatus } from "./persistence-status";
import type { SaveGame } from "../save/save-game";
import type { SessionSnapshot } from "../save/session-snapshot";
import {
  plannerSettingsWithGradientFactors,
  type PlannerSettings,
} from "../planner/dive-planner";
import {
  createSelectedRenderer,
  type WreckZone,
} from "../render/renderer";
import { RENDERER_START_TIMEOUT_MS, settleWithin } from "../render/start-timeout";
import {
  DIVE_COMPUTER_LOCALE,
  diveComputerText,
  translate,
  type DiveComputerKey,
  type MessageKey,
  type SupportedLocale,
} from "./i18n/catalog";
import {
  formatDepth,
  formatDuration,
  formatGasFraction,
  formatPartialPressure,
  formatPercent,
  formatPressure,
  formatVerticalRate,
  formatWholeMinutes,
} from "./i18n/formatters";
import { CCR_SETPOINT_STEP_BAR } from "../core/dive-state";
import { selectLoopRowDanger } from "./loop-danger";
import { ASCENT_CHEVRON_COUNT, ascentChevrons } from "./ascent-chevrons";
import { renderSetupScreen } from "./setup/setup-screen";
import {
  isSavedDiveExpired,
  setupForNextDive,
  setupFromSave,
} from "./setup/resume-setup";
import { renderGameOverScreen } from "./game-over";
import { renderPostDiveScreen } from "./post-dive";
import { createPostDiveSummary } from "../presentation/post-dive-summary";
import { siteGameplay } from "../sites/site-resources";
import { drawDiveSeed } from "./dive-seed";
import { helpPausesDive, type HelpContext } from "./help-content";
import { createHelpButton, createHelpOverlay } from "./help-overlay";
import { createDrillOverlay } from "./drill-overlay";
import { debriefingBackAction, diveBackAction } from "./back-policy";
import {
  HINT_MESSAGES,
  hintOpacity,
  loadHintStore,
  visibleHint,
  type HintStore,
} from "./onboarding-hints";
import {
  initialLocale,
  loadLocalePreference,
  nextLocale,
  type LocalePreference,
} from "./i18n/locale-preference";
import { createLanguageSwitch } from "./language-switch";
import { createHudScaleProbe, trackHudTextScale, trackSideFloor } from "./hud-text-scale";
import { loadSafetyAcknowledgement } from "./safety-acknowledgement";
import { isTurnBeepDue } from "./thirds-turn-beep";
import {
  isWarningBeepActive,
  selectWarning,
  selectWarningTier,
  type WarningSeverity,
} from "./hud-warning";

/** src/game-loop.js SAVE_INTERVAL_MS: an autosave at most every 3 real seconds. */
const SAVE_INTERVAL_MS = 3000;
import { createGasInfo, ndlText, syncGasInfo, type GasInfoElements } from "./gas-info";
import {
  gasInfoAvailable,
  gasInfoPageStillValid,
  nextGasInfoPage,
  type GasInfoPage,
} from "./gas-info-pages";
import {
  toInitialDiveOptions,
  toPlannerSettings,
  type DiveMode,
  type DiveSetup,
  type SiteId,
} from "./setup/dive-setup";
import {
  GameController,
  createWreckInitialState,
  type GameFrame,
} from "./game-controller";
import { bindDpad, createDpadButtons, prefersArrowGlyphs } from "./touch-dpad";
import { bindPress } from "./touch-press";
import {
  announceInstructor,
  createInstructorPanel,
  instructorAvailable,
  instructorPanelShown,
  isInstructorKey,
  trackDockHeight,
  trackHintBottom,
  trackHudHeight,
  instructorSide,
  syncInstructorPanel,
  type InstructorSide,
  type InstructorPanelElements,
} from "./instructor-panel";
import { selectInstructorPhysics } from "../presentation/instructor-physics";

interface HudElements {
  readonly shell: HTMLElement;
  /**
   * The dive computer, focused as the dive replaces the setup (#311): never
   * shrunk away, never clipped, and in portrait below the warning bar
   * (#137 A15, #287).
   */
  readonly diveComputer: HTMLElement;
  readonly viewport: HTMLElement;
  readonly depth: HTMLElement;
  readonly time: HTMLElement;
  readonly gas: HTMLElement;
  readonly cylinder: HTMLElement;
  readonly setpoint: HTMLElement;
  readonly loopPo2: HTMLElement;
  readonly oxygenCylinder: HTMLElement;
  readonly diluentCylinder: HTMLElement;
  readonly scrubber: HTMLElement;
  readonly ndl: HTMLElement;
  readonly ascentRate: HTMLElement;
  readonly ascentChevrons: HTMLElement;
  /** prefers-reduced-motion: the chevrons do not blink (docs/decisions.md). */
  readonly reducedMotion: MediaQueryList | null;
  readonly safetyStop: HTMLElement;
  readonly thirds: HTMLElement;
  readonly zone: HTMLElement;
  readonly status: HTMLElement;
  readonly speed: HTMLElement;
  readonly warning: HTMLElement;
  readonly tanks: HTMLElement;
  readonly ccr: HTMLElement;
  readonly movement: readonly HTMLButtonElement[];
  readonly torch: HTMLButtonElement;
  readonly fastForward: HTMLButtonElement;
  readonly mute: HTMLButtonElement;
  readonly help: HTMLButtonElement;
  readonly gasInfo: GasInfoElements;
  readonly surfacePrompt: HTMLElement;
  /** Says the dive is not being saved (#282). */
  readonly persistence: HTMLElement;
  readonly onboardingHint: HTMLElement;
  readonly instructor: InstructorPanelElements;
  /** Stops keeping the HUD's and the dock's heights for the instructor panel's place. */
  readonly stopHudTracking: () => void;
}

/**
 * What the app runs on (#137 A0), from bootstrap.ts, and what it keeps in
 * its store: the language switch's choice (#169) and the dive's save, whose
 * writes the one repository puts in order (#137 A4a). Legacy's hint flags
 * (#160) are read as each dive starts.
 */
interface AppServices {
  readonly platform: PlatformServices;
  /**
   * The platform's store, one operation at a time, for everything the app
   * keeps (#137 A4a): no write overtakes another, whoever made it.
   */
  readonly store: PersistentStore;
  readonly localePreference: LocalePreference;
  readonly repository: LocalSaveRepository;
  /** Whether the dive is being saved, shown when it is not (#282). */
  readonly persistence: PersistenceStatus;
}

/**
 * The instructor panel is on (#160, legacy's instructorMode): off on load,
 * and kept from one dive to the next, as legacy's resetDive() keeps it.
 */
let instructorOn = false;

const zoneMessageKeys: Record<WreckZone, MessageKey> = {
  exterior: "wreck.zone.exterior",
  bridge: "wreck.zone.bridge",
  accommodation: "wreck.zone.accommodation",
  "vehicle-deck": "wreck.zone.vehicle-deck",
  "crew-deck": "wreck.zone.crew-deck",
  "cargo-hold": "wreck.zone.cargo-hold",
  "engine-room": "wreck.zone.engine-room",
  bilge: "wreck.zone.bilge",
};

// The chip in the topbar and the alert paragraph describe the same state at
// two lengths, so both are derived from one severity rather than chosen
// separately. #138: `updateHud` used to set `has-warning` from the warning
// selection and then overwrite the chip with the normal string three lines
// later, so a failing dive still read "Simulation running" and the only thing
// saying otherwise was the chip turning red — meaning encoded through colour
// alone, which docs/decisions.md:100 rules out. src/app/hud-warning.ts
// chooses the severity.

// The dive computer reads English in every locale (#232): its labels, its
// warnings and the numbers it shows, which DC formats. Everything else here
// takes the player's locale.
const DC = DIVE_COMPUTER_LOCALE;

// Full sentence for the role=alert region. Both maps are the dive
// computer's (#232), English in every locale.
const warningAlertKeys: Record<WarningSeverity, DiveComputerKey> = {
  lowGas: "diveComputer.alert.lowGas",
  scrubberLow: "diveComputer.alert.scrubberLow",
  oxygen: "diveComputer.alert.oxygen",
  fastAscent: "diveComputer.alert.fastAscent",
  co2: "diveComputer.alert.co2",
  failure: "diveComputer.alert.failure",
  ceiling: "diveComputer.alert.ceiling",
  reserve: "diveComputer.alert.reserve",
  lowNdl: "diveComputer.alert.lowNdl",
  narcosis: "diveComputer.alert.narcosis",
};

// Short form for the status chip, which sits in the topbar away from the
// alert text and has to stand on its own.
const warningStatusKeys: Record<WarningSeverity, DiveComputerKey> = {
  lowGas: "diveComputer.status.lowGas",
  scrubberLow: "diveComputer.status.scrubberLow",
  oxygen: "diveComputer.status.oxygen",
  fastAscent: "diveComputer.status.fastAscent",
  co2: "diveComputer.status.co2",
  failure: "diveComputer.status.failure",
  ceiling: "diveComputer.status.ceiling",
  reserve: "diveComputer.status.reserve",
  lowNdl: "diveComputer.status.lowNdl",
  narcosis: "diveComputer.status.narcosis",
};

const thirdsPhaseKeys: Record<RuleOfThirdsPhase, DiveComputerKey> = {
  outbound: "diveComputer.thirds.outbound",
  turn: "diveComputer.thirds.turn",
  reserve: "diveComputer.thirds.reserve",
};

const safetyStopPhaseKeys: Record<PresentationSafetyStop["phase"], DiveComputerKey> = {
  planned: "diveComputer.safetyStop.planned",
  running: "diveComputer.safetyStop.running",
  paused: "diveComputer.safetyStop.paused",
  complete: "diveComputer.safetyStop.complete",
};

/**
 * Resolves once the safety gate, or the setup screen, is up. The stored
 * language choice and the safety acknowledgement (#305) are read first, so
 * the first screen opens in the language and is the right one. With the
 * current safety text accepted at an earlier load, the save is read at once
 * and the setup screen opens without the gate; otherwise the save is read as
 * the gate is accepted. Either way it is awaited before the setup screen, and
 * so before any dive, is built.
 */
export async function renderWreckApplication(
  root: HTMLElement,
  platform: PlatformServices,
  requestedLocale?: SupportedLocale,
): Promise<void> {
  const store = serialStore(platform.store);
  const services: AppServices = {
    platform,
    store,
    localePreference: await loadLocalePreference(store),
    // A dive resumed from a legacy save gets its own seed too (#219).
    repository: new LocalSaveRepository(store, { legacySeed: drawDiveSeed }),
    persistence: new PersistenceStatus(),
  };
  const acknowledgement = await loadSafetyAcknowledgement(store);
  // The stored choice, else the browser's, unless the caller names one. The
  // gate's language switch (#169) changes it, and the setup screen takes it.
  let locale = requestedLocale ?? initialLocale(services.localePreference);
  applyDocumentLocale(locale);

  // Accepted at an earlier load, this text's version: the gate is not shown
  // again, and the setup screen opens as it does after Accept, focused as
  // then (#311). The text stays reachable from it (showSafetyReview).
  if (acknowledgement.acknowledged()) {
    showSetupScreen(services, root, locale, undefined, await loadSavedDive(services));
    return;
  }

  let accepted = false;
  const mount = (methodologyOpen: boolean): HTMLElement => {
    const gate = createSafetyGate(locale, {
      review: false,
      methodologyOpen,
      // Redrawn in place in the other language, so the reader can read what
      // they accept in it; an open methodology stays open, and the focus
      // stays on the switch. Once accepted, the gate is on its way out.
      onSwitchLocale: () => {
        if (accepted) return;
        locale = nextLocale(locale);
        changeLocale(services, locale);
        const open = gate.querySelector("details")?.open ?? false;
        mount(open).querySelector<HTMLElement>("[data-safety-locale]")?.focus();
      },
      onAction: () => {
        if (accepted) return;
        accepted = true;
        for (const control of gate.querySelectorAll("button")) {
          control.disabled = true;
        }
        // Kept for the next load, through the store before the save's read.
        acknowledgement.accept();
        void loadSavedDive(services).then((saved) =>
          showSetupScreen(services, root, locale, undefined, saved),
        );
      },
    });
    root.replaceChildren(gate);
    return gate;
  };
  mount(false);
}

/** The page's language and title follow the player's locale (#169). */
function applyDocumentLocale(locale: SupportedLocale): void {
  document.documentElement.lang = locale;
  document.title = translate(locale, "wreck.brand");
}

/**
 * The language switch's choice (#169), from the safety gate or the setup
 * screen alike: kept for the next load, and the page's language follows.
 */
function changeLocale(services: AppServices, locale: SupportedLocale): void {
  services.localePreference.save(locale);
  applyDocumentLocale(locale);
}

/**
 * The save on the first setup screen, as legacy's loadSavedDive() reads it
 * once at load into _pendingResumeDive (#191). Storage that cannot be read,
 * and a save more than an hour old, offer no dive to resume; the first marks
 * persistence degraded (#282). Never rejects.
 */
async function loadSavedDive(services: AppServices): Promise<SaveGame | null> {
  const { repository } = services;
  try {
    const result = await repository.load();
    if (result.status !== "loaded") return null;
    // Legacy's loadSavedDive() clears a save older than an hour.
    if (isSavedDiveExpired(result.saveGame, Date.now())) {
      clearSave(repository);
      return null;
    }
    return result.saveGame;
  } catch (error) {
    console.error(error);
    services.persistence.unreadable();
    return null;
  }
}

// Gate -> setup -> dive. The gate and the setup screen are the app's top
// level, the setup its start destination, to which every other screen's back
// leads (#296): neither registers a back handler, so the platform's back
// leaves the app from them. The setup screen owns a keyboard listener, so its
// disposer runs before anything else is mounted; leaving it attached would
// let `1`-`8` keep reconfiguring a dive that had already started.
//
// A saved dive is offered on the screen until the diver chooses (#191), as
// legacy's resume banner offers it: Resume continues it on the save's own
// settings, Discard clears it, and Start begins a new dive on the screen's,
// whose saves replace it. It used to be resumed by Start, silently, with
// the screen's settings discarded.
function showSetupScreen(
  services: AppServices,
  root: HTMLElement,
  startLocale: SupportedLocale,
  initialSetup?: DiveSetup,
  savedDive: SaveGame | null = null,
  fromSafetyReview = false,
): void {
  // The language switch (#169) changes it here; the dive, its screens and
  // the next setup screen take it from here.
  let locale = startLocale;
  let pending = savedDive;
  const start = (setup: DiveSetup, resumed: SaveGame | null) => {
    void startWreckSimulation(services, root, locale, setup, resumed).catch(
      (error: unknown) => {
        console.error(error);
        renderStartError(root, locale);
      },
    );
  };
  const dispose = renderSetupScreen(root, {
    locale,
    ...(initialSetup ? { initialSetup } : {}),
    ...(pending
      ? {
          resume: {
            onContinue: (screen: DiveSetup) => {
              const resumed = pending;
              if (!resumed) return;
              dispose();
              // The setup the dive was configured with, so the game over
              // and the debriefing return to it, as legacy's
              // restoreDiveState() leaves it in its gas setup, with the
              // screen's per-mode memory, which it leaves alone.
              start(setupFromSave(resumed, screen.savedModes, screen.drillsEnabled), resumed);
            },
            onDiscard: () => {
              pending = null;
              // Legacy's discardSavedDive(): clearSavedDive().
              clearSave(services.repository);
            },
          },
        }
      : {}),
    onLocaleChange: (next) => {
      locale = next;
      changeLocale(services, next);
    },
    // The safety text after the gate (#305), and back to this screen as it
    // stands: its settings, the language, a saved dive still on offer.
    onSafety: (setup) => {
      dispose();
      showSafetyReview(services, root, locale, (reviewLocale) =>
        showSetupScreen(services, root, reviewLocale, setup, pending, true),
      );
    },
    ...(fromSafetyReview ? { initialFocus: "safety" as const } : {}),
    onStart: (setup) => {
      dispose();
      if (!isRenderableSite(setup.siteId)) {
        renderUnavailableSite(services, root, locale, pending);
        return;
      }
      start(setup, null);
    },
  });
}

// Which sites the renderer can draw is a composition-root fact, not the setup
// screen's: dive-setup.ts offers all four authored sites and this decides what
// to do with one that has no scene yet (#158). The list grows as #164-#167
// land, and the screen needs no edit for it.
const RENDERABLE_SITES: readonly SiteId[] = ["wreck"];

function isRenderableSite(siteId: SiteId): boolean {
  return RENDERABLE_SITES.includes(siteId);
}

function renderUnavailableSite(
  services: AppServices,
  root: HTMLElement,
  locale: SupportedLocale,
  savedDive: SaveGame | null,
): void {
  const panel = document.createElement("section");
  panel.className = "start-error";
  panel.dataset.unavailableSite = "true";
  panel.setAttribute("aria-labelledby", "unavailable-site-heading");
  const heading = createElement(
    "h1",
    "",
    translate(locale, "setup.unavailableSite.heading"),
  );
  heading.id = "unavailable-site-heading";
  heading.tabIndex = -1;
  const body = createElement(
    "p",
    "",
    translate(locale, "setup.unavailableSite.body"),
  );
  const back = document.createElement("button");
  back.type = "button";
  back.className = "primary-action";
  back.dataset.backToSetup = "true";
  back.textContent = translate(locale, "setup.unavailableSite.back");
  // No dive was started, so a saved one is still on offer. The platform's
  // back is this Back too (#296).
  const leave = () => {
    stopBack();
    showSetupScreen(services, root, locale, undefined, savedDive);
  };
  const stopBack = services.platform.backNavigation.onBack(() => {
    leave();
    return true;
  });
  back.addEventListener("click", leave);

  panel.append(heading, body, back);
  root.replaceChildren(panel);
  // Start's other outcome, so focus moves as it does to the dive (#311).
  heading.focus();
}

/**
 * The safety text after the gate (#305): the gate's own screen, its
 * methodology open and its language switch working, with Back to the setup
 * screen in place of Accept. Nothing is accepted or stored here but the
 * language. `back` gets the language the reader leaves in.
 */
function showSafetyReview(
  services: AppServices,
  root: HTMLElement,
  startLocale: SupportedLocale,
  back: (locale: SupportedLocale) => void,
): void {
  let locale = startLocale;
  // The platform's back is the review's Back (#296): it was opened from the
  // setup screen, and returns there.
  const leave = () => {
    stopBack();
    back(locale);
  };
  const stopBack = services.platform.backNavigation.onBack(() => {
    leave();
    return true;
  });
  const mount = (methodologyOpen: boolean): HTMLElement => {
    const screen = createSafetyGate(locale, {
      review: true,
      methodologyOpen,
      onSwitchLocale: () => {
        locale = nextLocale(locale);
        changeLocale(services, locale);
        const open = screen.querySelector("details")?.open ?? false;
        mount(open).querySelector<HTMLElement>("[data-safety-locale]")?.focus();
      },
      onAction: leave,
    });
    root.replaceChildren(screen);
    return screen;
  };
  // A screen that replaces another, so focus moves to its heading (#311).
  mount(true).querySelector<HTMLElement>("#safety-heading")?.focus();
}

interface SafetyGateOptions {
  /**
   * The safety text reached from the setup screen (#305): Back in place of
   * Accept, and the heading a focus target, as the screen replaces another.
   */
  readonly review: boolean;
  /** The methodology is drawn open, as it was before a language switch. */
  readonly methodologyOpen: boolean;
  readonly onSwitchLocale: () => void;
  /** Accept on the first-run gate, Back on the review. */
  readonly onAction: () => void;
}

function createSafetyGate(
  locale: SupportedLocale,
  options: Readonly<SafetyGateOptions>,
): HTMLElement {
  const gate = document.createElement("section");
  gate.className = "safety-gate";
  gate.setAttribute("aria-labelledby", "safety-heading");
  if (options.review) gate.dataset.safetyReview = "true";

  // The setup screen's language switch, offered here too so a first-time
  // reader reads the safety text in their language before accepting it: a
  // departure from legacy, whose first screen is the gas setup
  // (docs/decisions.md, #169, 2026-11-14). First in the gate, where a reader
  // who cannot read the rest finds it before anything else.
  const language = document.createElement("div");
  language.className = "safety-language";
  const languageButton = createLanguageSwitch(locale, options.onSwitchLocale);
  languageButton.dataset.safetyLocale = "true";
  language.append(languageButton);

  const eyebrow = createElement(
    "p",
    "safety-eyebrow",
    translate(locale, "wreck.safety.eyebrow"),
  );
  const heading = createElement(
    "h1",
    "safety-heading",
    translate(locale, "wreck.safety.heading"),
  );
  heading.id = "safety-heading";
  // Focused as the review opens (#311), never in the tab order.
  if (options.review) heading.tabIndex = -1;
  const summary = createElement(
    "p",
    "safety-summary",
    translate(locale, "wreck.safety.summary"),
  );
  const notices = document.createElement("ul");
  notices.className = "safety-notices";
  for (const key of [
    "wreck.safety.training",
    "wreck.safety.emergency",
  ] as const) {
    const item = document.createElement("li");
    item.textContent = translate(locale, key);
    notices.append(item);
  }

  const methodology = document.createElement("details");
  methodology.id = "safety-methodology";
  methodology.className = "methodology";
  methodology.open = options.methodologyOpen;
  const methodologyHeading = document.createElement("summary");
  methodologyHeading.textContent = translate(
    locale,
    "wreck.safety.methodologyHeading",
  );
  const methodologyCopy = document.createElement("p");
  methodologyCopy.textContent = translate(locale, "wreck.safety.methodology");
  methodology.append(methodologyHeading, methodologyCopy);

  const actions = document.createElement("div");
  actions.className = "safety-actions";
  const action = document.createElement("button");
  action.type = "button";
  action.className = "primary-action";
  if (options.review) {
    // Back to the setup screen, in the words of the unavailable site's Back.
    action.dataset.safetyBack = "true";
    action.textContent = translate(locale, "setup.unavailableSite.back");
  } else {
    action.dataset.acceptSafety = "true";
    action.textContent = translate(locale, "wreck.safety.accept");
  }
  action.addEventListener("click", options.onAction);
  // No second action beside it. This used to link to
  // /src/diving-simulator.html, which only resolves when the legacy client is
  // served from the same origin — in a dist/-only package, and so in any
  // Capacitor build, it is a dead link on the first screen a player sees
  // (#161, #137 §4.8). The legacy client stays reachable at its own URL for as
  // long as it is deployed; it is not this shell's job to advertise it.
  actions.append(action);

  gate.append(language, eyebrow, heading, summary, notices, methodology, actions);
  return gate;
}

/**
 * `resumed` is the save the diver chose to continue, and `setup` then the
 * setup rebuilt from it (#191); a new dive has no save and its own setup.
 */
async function startWreckSimulation(
  services: AppServices,
  root: HTMLElement,
  locale: SupportedLocale,
  setup: DiveSetup,
  resumed: SaveGame | null,
): Promise<void> {
  const { platform, repository } = services;
  // Read before the controller is built, so a frame asks the store nothing,
  // and after the last dive's flags are written.
  const hintStore = await loadHintStore(services.store);
  // A save of a dive that has already ended at the surface is not resumed
  // into a dive the model would move no further: it shows its debriefing, as
  // the dive would have on that tick. No client writes one now, since a
  // completed dive clears its save on that tick (#223), but the codec accepts
  // one from v12 on.
  if (resumed?.state.completed) {
    endInPostDive(services, root, locale, setup, hintStore, resumed.state);
    return;
  }
  const hud = createWreckShell(locale);
  root.replaceChildren(hud.shell);
  // The setup's Start went with it, so focus moves into the dive (#311), as
  // the game-over and debriefing screens move it to their headings. Not to
  // the topbar's heading: the topbar shrinks it to nothing on a narrow
  // screen, and a warning's bar stands over it in portrait (#287). The dive
  // computer is never shrunk away or clipped, and in portrait the bar ends
  // above it. The dive's keys are read on the window, so they reach it from
  // there.
  hud.diveComputer.focus();
  const audio = new WebAudioService();
  // Asked for here, inside the Start press that unlocks sound, but not waited
  // for (#319): the dive does not need its sound to start. A context that
  // cannot start, as Firefox's on a machine with no audio output, keeps its
  // resume pending for good, and waiting on it left the player on an empty
  // dive shell with no error. Until it runs, a cue is not played (`play`).
  void audio.resume().catch((error: unknown) => console.error(error));
  // The renderer's chunk, the largest the start loads, gets the limit its
  // start gets in `mount` (#319): one that never arrives fails as the start
  // error rather than leaving the dive shell empty. One that arrives late was
  // never mounted, so nothing of it is left to tear down. The sound is: it
  // started its ambience in the resume above, and a start error is silent, as
  // when the start fails later (the catch around `controller.start`).
  let renderer: Awaited<ReturnType<typeof createSelectedRenderer>>;
  try {
    renderer = await settleWithin(createSelectedRenderer(), RENDERER_START_TIMEOUT_MS, () => undefined);
  } catch (error) {
    audio.destroy();
    throw error;
  }
  // The dive and the factors it is planned with have to come from the same
  // place. Taking the state from the save and the factors from the setup
  // screen the reload had just drawn continued a 50/80 dive on 35/75: same
  // tissues, same gas, same clock, different ceiling (#158 review).
  const plannerSettings = resumed
    ? plannerSettingsWithGradientFactors(
        resumed.gradientFactors.lowPercent,
        resumed.gradientFactors.highPercent,
      )
    : toPlannerSettings(setup);
  // The mode travels like the gradient factors: from the save when the dive
  // is resumed, from the setup screen when it is new (#185 review).
  const diveMode: DiveMode = resumed ? resumed.diveMode : setup.mode;
  // Legacy saves every 3 real seconds (src/game-loop.js SAVE_INTERVAL_MS).
  // Counting dive seconds instead saved every 0.17 real seconds under
  // fast-forward, and the save now carries the depth profile (#204
  // pre-review).
  let lastSaveMs = performance.now();
  let gasInfoPage: GasInfoPage | null = null;
  // The Info button and the open page, as of `frame`: offered while the dive
  // is under way, at any depth, as legacy's 'diving' state (#168 PR 3).
  const syncGasInfoPage = (frame: Readonly<GameFrame>) =>
    syncGasInfo(
      hud.gasInfo,
      gasInfoPage,
      gasInfoAvailable(frame.presentation, diveMode, frame.awaitingDescent),
      frame.presentation,
      plannerSettings,
    );
  // Set when the dive ends, in a failure or at the surface. From then on
  // nothing is saved: legacy clears the save once it has left 'diving'
  // (game-loop.js maybeSaveDiveState() saves only in 'diving', 'surface' and
  // 'drill'; clearSavedDive()), because an ended dive is not one to resume.
  let ended = false;
  let thirdsTurnWarned: boolean | null = null;
  let helpOpen = false;
  // A training drill's decision and debriefing (#160). The callbacks run on
  // the diver's input, once the controller below exists.
  const drillOverlay = createDrillOverlay({
    locale,
    onChoose: (index) => controller.chooseDrillOption(index),
    onContinue: () => controller.dismissDrillDebrief(),
    // A direction held on the D-pad is let go, as under the help (#168).
    onOpen: () => dpad.releaseAll(),
  });
  let lastFrame: Readonly<GameFrame> | null = null;
  let instructorSideNow: InstructorSide = "right";
  // The instructor panel (#160): its toggle, its place under the help and the
  // gas page, and its values, from the state the frame was drawn from.
  const syncInstructor = (frame: Readonly<GameFrame>) => {
    const available = instructorAvailable(frame);
    const shown = instructorPanelShown(instructorOn, available, { help: helpOpen, gasInfo: gasInfoPage !== null });
    syncInstructorPanel(
      hud.instructor,
      { on: instructorOn, available, physics: shown ? selectInstructorPhysics(controller.authoritativeState) : null },
      locale,
    );
    // Where it stands beside the HUD, the onboarding hint moves over (diagnostic.css).
    hud.shell.classList.toggle("has-instructor", shown);
    // On a wide screen, the side the diver is not drawn on (#271).
    instructorSideNow = instructorSide(frame.scene.routePositionM, frame.scene.facing, instructorSideNow);
    if (hud.shell.dataset.instructorSide !== instructorSideNow) {
      hud.shell.dataset.instructorSide = instructorSideNow;
    }
  };
  const controller = new GameController({
    renderer,
    // The save when the diver chose to resume it, a new dive on the setup
    // otherwise (#191).
    initialState:
      resumed?.state ?? createWreckInitialState(toInitialDiveOptions(setup)),
    // Where on the route the saved dive was (#222), so a dive resumed inside
    // the wreck stays there, facing the same way with the torch as it was
    // (#137 A4b).
    initialSession: resumed?.session,
    // The drill under way when it was saved (#160).
    initialDrill: resumed?.drill,
    // The configured gradient factors, or the planner keeps using its
    // defaults and the GF controls change a number nobody reads (#158 review).
    plannerSettings,
    hintStore,
    drillsEnabled: setup.drillsEnabled,
    onAuthoritativeState: (state, session, drill) => {
      if (ended) {
        return;
      }
      // Completion (#159): legacy switches to its post-dive screen on the
      // tick the diver surfaces. The save is cleared on that first completed
      // state, before anything could write it again, as legacy's
      // clearSavedDive() (#223 pre-review). The teardown waits for a
      // microtask, as the game over's does, so the controller is not
      // destroyed from inside its own frame callback; the debriefing reads
      // this state, which the model no longer moves.
      if (state.completed) {
        ended = true;
        clearSave(repository);
        queueMicrotask(() => {
          teardown();
          endInPostDive(services, root, locale, setup, hintStore, state);
        });
        return;
      }
      const nowMs = performance.now();
      if (nowMs - lastSaveMs > SAVE_INTERVAL_MS) {
        saveState(services, state, session, drill, plannerSettings, diveMode);
        lastSaveMs = nowMs;
      }
    },
    onFrame: (frame) => {
      // Game over (#159): legacy switches to its game-over screen on the tick
      // the dive fails. The teardown waits for a microtask so the controller
      // is not destroyed from inside its own frame callback.
      if (frame.presentation.status === "failed" && !ended) {
        ended = true;
        const failed = frame.presentation;
        queueMicrotask(() => endInGameOver(failed));
        return;
      }
      if (ended) {
        return;
      }
      updateHud(hud, frame, locale);
      drillOverlay.sync(frame.drill);
      lastFrame = frame;
      // A page the dive no longer has closes: legacy leaves infoPageMode
      // behind the game-over screen, where it is not drawn.
      if (!gasInfoPageStillValid(gasInfoPage, frame.presentation, diveMode, frame.awaitingDescent)) {
        gasInfoPage = null;
      }
      syncGasInfoPage(frame);
      syncOnboardingHint(
        hud.onboardingHint,
        visibleHint(frame.hint, {
          help: helpOpen,
          gasInfo: gasInfoPage !== null,
          fastForward: frame.fastForward.active,
        }),
        locale,
      );
      syncInstructor(frame);
      syncPersistenceNotice(hud.persistence, services.persistence.degraded, locale);
      audio.update({
        elapsedRealS: frame.scene.elapsedRealS,
        warningActive: isWarningBeepActive(frame.presentation),
      });
      // Legacy's playAlertBeep() as the turn of the rule of thirds latches
      // (src/game-loop.js, Issue #27): once, on the frame it latches. A dive
      // resumed past its turn has latched already, so the first frame only
      // takes the value.
      const turnWarned = frame.presentation.ruleOfThirds?.turnWarned ?? false;
      if (isTurnBeepDue(thirdsTurnWarned, turnWarned)) {
        audio.play("alert.warning");
      }
      thirdsTurnWarned = turnWarned;
    },
  });

  const dpad = bindDpad(hud.movement, controller);
  bindTankControls(hud.tanks, controller);
  bindLoopControls(hud.ccr, controller);
  // Each context control takes a press from any finger, a second one while
  // a thumb holds the D-pad included, as legacy's touchstart does (#168).
  bindPress(hud.torch, "button", () => controller.toggleTorch());
  bindPress(hud.fastForward, "button", () => controller.toggleFastForward());
  // Gas information (#163). UI state only — which page is open changes
  // nothing the model or the save knows about, so it lives here and not in
  // the controller. The key and the button both walk the same cycle.
  const cycleGasInfo = () => {
    if (!lastFrame) {
      return;
    }
    gasInfoPage = nextGasInfoPage(gasInfoPage, lastFrame.presentation, diveMode, lastFrame.awaitingDescent);
    syncGasInfoPage(lastFrame);
  };
  bindPress(hud.gasInfo.toggle, "button", cycleGasInfo);
  const closeGasInfo = () => {
    if (lastFrame && gasInfoPage !== null) {
      gasInfoPage = null;
      syncGasInfoPage(lastFrame);
    }
  };
  // I walks the pages and Escape closes them, as src/state.js binds both.
  // Each is claimed only when it does something, like every dive key here;
  // a modified I (Ctrl+I and the like) is the browser's.
  const handleGasInfoKey = (event: KeyboardEvent) => {
    if (!lastFrame || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (
      event.key.toLowerCase() === "i" &&
      !event.repeat &&
      gasInfoAvailable(lastFrame.presentation, diveMode, lastFrame.awaitingDescent)
    ) {
      event.preventDefault();
      cycleGasInfo();
    } else if (event.key === "Escape" && gasInfoPage !== null) {
      event.preventDefault();
      closeGasInfo();
    }
  };
  window.addEventListener("keydown", handleGasInfoKey);
  // L and its button (#160): only while diving, as legacy's.
  const toggleInstructor = () => {
    if (!lastFrame || !instructorAvailable(lastFrame)) {
      return;
    }
    instructorOn = !instructorOn;
    announceInstructor(hud.instructor, instructorOn, locale);
    syncInstructor(lastFrame);
  };
  // Pressed by any finger, as the other context controls (#168).
  bindPress(hud.instructor.toggle, "button", toggleInstructor);
  const handleInstructorKey = (event: KeyboardEvent) => {
    if (isInstructorKey(event) && !event.repeat && lastFrame && instructorAvailable(lastFrame)) {
      event.preventDefault();
      toggleInstructor();
    }
  };
  window.addEventListener("keydown", handleInstructorKey);
  // The help overlay (#160): H, ? or the topbar's button. Under water it
  // stops the dive while it is open, as legacy's showHelp skips
  // updateDiving().
  const help = createHelpOverlay({
    locale,
    context: () =>
      diveHelpContext(controller.authoritativeState, controller.awaitingDescent, diveMode),
    // A direction held on the D-pad is let go: the modal leaves the pad
    // inert, so its pointerup need never arrive (#168).
    onOpen: (context) => {
      dpad.releaseAll();
      helpOpen = true;
      controller.setPaused("help", helpPausesDive(context.state));
    },
    onClose: () => {
      helpOpen = false;
      controller.setPaused("help", false);
    },
    hints: { dismissed: hintStore.dismissed, dismiss: () => controller.dismissHints() },
  });
  bindPress(hud.help, "button", () => help.open());
  // The platform's back (#296, #137 A6): what is open over the dive closes,
  // the topmost first, as its own key or button closes it; with nothing open
  // it opens the help, which stops the dive under water. Back never leaves a
  // dive. Removed with the dive (teardown).
  const stopBack = platform.backNavigation.onBack(() => {
    const gasPage = gasInfoPage !== null;
    const action = diveBackAction({
      help: helpOpen,
      drill: lastFrame?.drill?.phase ?? null,
      gasPage,
      // Shown and drawn: on a rebreather on a short screen held upright a
      // warning leaves the open panel announced but not drawn, 1x1 and
      // clipped (#339), and back then pauses as with nothing open.
      instructorPanel:
        lastFrame !== null &&
        instructorPanelShown(instructorOn, instructorAvailable(lastFrame), { help: helpOpen, gasInfo: gasPage }) &&
        isDrawn(hud.instructor.panel),
    });
    if (action === "close-help") help.close();
    else if (action === "end-drill-debrief") controller.dismissDrillDebrief();
    else if (action === "close-gas-page") closeGasInfo();
    else if (action === "close-instructor") toggleInstructor();
    else if (action === "pause") help.open();
    return true;
  });
  bindPress(hud.mute, "button", () => {
    audio.setMuted(!audio.muted);
    hud.mute.setAttribute("aria-pressed", String(audio.muted));
  });
  // The page in the background (#137 A5): on a phone it may be reclaimed
  // with no pagehide, so the dive is saved now, as on pagehide, and stands
  // still until the diver is back, with the controls held as it went let go.
  // The help's pause is its own: coming back does not lift it. The screen is
  // kept on while the dive is on screen and the page visible (A9). A page
  // hidden while the renderer loaded goes to the background here, at once.
  const { wakeLock } = platform;
  const stopWatchingLifecycle = platform.lifecycle.watch({
    background: () => {
      saveOnLeaving();
      dpad.releaseAll();
      controller.setPaused("background", true);
      wakeLock.release();
      void audio.suspend().catch((error: unknown) => console.error(error));
    },
    foreground: () => {
      controller.setPaused("background", false);
      wakeLock.hold();
      void audio.resume().catch((error: unknown) => console.error(error));
    },
  });
  if (platform.lifecycle.inForeground) {
    wakeLock.hold();
  }
  // Legacy is silent after the dive: its only beep is drawn with the dive
  // computer, which neither its post-dive nor its game-over state draws. The
  // teardown destroys the sound with the dive, so a dive surfaced on low gas
  // does not go on sounding its alarm (#223 pre-review).
  const teardown = () => {
    stopBack();
    dpad.dispose();
    stopWatchingLifecycle();
    wakeLock.release();
    window.removeEventListener("keydown", handleGasInfoKey);
    window.removeEventListener("keydown", handleInstructorKey);
    hud.stopHudTracking();
    help.destroy();
    drillOverlay.destroy();
    // Removed here too, not only by its own `once`: after a game over the
    // page stays open, and each ended dive would otherwise keep its
    // destroyed controller, renderer and HUD reachable (#190 pre-review).
    window.removeEventListener("pagehide", handlePageHide);
    controller.destroy();
    audio.destroy();
  };
  const endInGameOver = (failed: Readonly<PresentationState>) => {
    const next = setupForNextDive(setup, controller.authoritativeState);
    teardown();
    clearSave(repository);
    // Back to the setup, keeping what was configured, as legacy's Enter
    // returns to its gas setup with the same settings. For a resumed dive
    // that is the setup rebuilt from its save (#191). A rebreather's
    // cylinders stay as the dive left them (setupForNextDive).
    const retry = () => {
      stopBack();
      disposeGameOver();
      showSetupScreen(services, root, locale, next);
    };
    // The platform's back is Retry (#296): the setup screen is where back
    // leaves the app from, so it leads there, as Retry does.
    const stopBack = services.platform.backNavigation.onBack(() => {
      retry();
      return true;
    });
    const disposeGameOver = renderGameOverScreen(root, {
      locale,
      content: {
        // status "failed" means failureReason is set.
        reason: failed.failureReason!,
        elapsedTimeS: failed.elapsedTimeS,
        maxDepthM: failed.maxDepthM,
        // The only site that renders is the wreck (RENDERABLE_SITES).
        overhead: siteGameplay("wreck")?.hasOverhead ?? false,
      },
      onRetry: retry,
    });
  };
  /** The save on pagehide and in the background, of a dive not yet over. */
  function saveOnLeaving(): void {
    if (ended || controller.authoritativeState.completed) {
      return;
    }
    saveState(
      services,
      controller.authoritativeState,
      controller.session,
      controller.drill,
      plannerSettings,
      diveMode,
    );
    lastSaveMs = performance.now();
  }
  function handlePageHide(): void {
    if (ended) {
      return;
    }
    saveOnLeaving();
    teardown();
  }
  window.addEventListener("pagehide", handlePageHide, { once: true });
  try {
    await controller.start(hud.viewport);
  } catch (error) {
    stopBack();
    stopWatchingLifecycle();
    wakeLock.release();
    help.destroy();
    drillOverlay.destroy();
    controller.destroy();
    audio.destroy();
    throw error;
  }
}

/** What the help overlay lists for the dive under way (#160). */
function diveHelpContext(
  state: DiveState,
  awaitingDescent: boolean,
  diveMode: DiveMode,
): HelpContext {
  return {
    state: awaitingDescent ? "surface" : "diving",
    // Legacy's gate for I, which gasInfoAvailable applies under water.
    gasInfo: diveMode === "tec" || diveMode === "ccr",
    // The model refuses a switch on a rebreather, bailed out or not.
    switchableCylinders: state.ccr === null ? state.tanks.length : 0,
    loopControls: state.ccr !== null && !state.ccr.onBailout,
    // The face the D-pad shows (createDpadButtons).
    arrowGlyphs: prefersArrowGlyphs(),
  };
}

/**
 * Hands the state to the repository, which writes it in turn (#137 A4a), and
 * records whether the store took it (#282).
 */
function saveState(
  services: AppServices,
  state: DiveState,
  session: Readonly<SessionSnapshot>,
  drill: Readonly<DrillState>,
  settings: Readonly<PlannerSettings>,
  diveMode: DiveMode,
): void {
  void services.repository
    .save(
      state,
      {
        lowPercent: settings.gfLowPercent,
        highPercent: settings.gfHighPercent,
      },
      Date.now(),
      diveMode,
      session,
      drill,
    )
    .then(
      (outcome) => services.persistence.saveSettled(outcome),
      (error: unknown) => console.error(error),
    );
}

/**
 * The notice that the dive is not being saved (#282), written when the state
 * changes, after the region is on the page, so a dive that starts unsaved
 * announces it too. The whole sentence is what is announced; the short form
 * is for the eye alone, on screens too small for the sentence
 * (diagnostic.css).
 */
function syncPersistenceNotice(
  notice: HTMLElement,
  degraded: boolean,
  locale: SupportedLocale,
): void {
  if (degraded === notice.hasChildNodes()) {
    return;
  }
  if (!degraded) {
    notice.replaceChildren();
    return;
  }
  const short = createElement(
    "span",
    "persistence-notice-short",
    translate(locale, "wreck.persistence.degradedShort"),
  );
  short.setAttribute("aria-hidden", "true");
  notice.replaceChildren(
    createElement("span", "persistence-notice-full", translate(locale, "wreck.persistence.degraded")),
    short,
  );
}

/** A clearing the store refuses leaves the save; the dive ends regardless. */
function clearSave(repository: LocalSaveRepository): void {
  void repository.clear();
}

/**
 * The end of a dive at the surface (#159): the save is cleared, as legacy
 * clears it once the dive has left 'diving', and the debriefing is shown.
 * Diving again returns to the setup as it was, as legacy's Enter returns to
 * its gas setup with the same settings.
 */
function endInPostDive(
  services: AppServices,
  root: HTMLElement,
  locale: SupportedLocale,
  setup: DiveSetup,
  hintStore: HintStore,
  state: DiveState,
): void {
  clearSave(services.repository);
  // Legacy's post-dive state shows the help overlay too (#160), the case
  // #120 fixed there; the dive's controls are those of the dive just ended.
  const help = createHelpOverlay({
    locale,
    context: () => ({
      ...diveHelpContext(state, false, setup.mode),
      state: "post-dive",
    }),
    hints: hintStore,
  });
  const diveAgain = () => {
    stopBack();
    help.destroy();
    dispose();
    showSetupScreen(services, root, locale, setupForNextDive(setup, state));
  };
  // The platform's back closes the help over it (#296), and with none open is
  // Dive again: the setup screen is where back leaves the app from, so it
  // leads there, as Dive again does.
  const stopBack = services.platform.backNavigation.onBack(() => {
    if (debriefingBackAction(help.isOpen) === "close-help") help.close();
    else diveAgain();
    return true;
  });
  const dispose = renderPostDiveScreen(root, {
    locale,
    summary: createPostDiveSummary(state, {
      // The only site that renders is the wreck (RENDERABLE_SITES).
      overheadSite: siteGameplay("wreck")?.hasOverhead ?? false,
    }),
    onDiveAgain: diveAgain,
    onHelp: () => help.open(),
  });
}

function createWreckShell(locale: SupportedLocale): HudElements {
  const shell = document.createElement("section");
  shell.className = "wreck-shell";

  const topbar = document.createElement("header");
  topbar.className = "wreck-topbar";
  const identity = document.createElement("div");
  identity.className = "wreck-identity";
  identity.append(
    createElement("p", "wreck-eyebrow", translate(locale, "wreck.preview")),
    createElement("h1", "wreck-title", translate(locale, "wreck.site")),
  );
  const status = createElement(
    "p",
    "status-chip",
    translate(locale, "wreck.hud.normal"),
  );
  // Deliberately NOT a live region, and deliberately unnamed.
  //
  // The chip carried aria-label="Simulation status", which ARIA prohibits on
  // role=paragraph — conforming AT already discarded it, so it never named
  // anything. The obvious repair is role=status, and that is wrong here: it
  // would make this a second live region fed by the same severity as the
  // role=alert paragraph below, so every warning would be announced twice —
  // once assertively, then again from the queued polite update.
  //
  // The alert region owns announcement. This chip exists for the sighted
  // reader who cannot rely on the colour, and its own text says which state
  // it is in ("Simulation running", "⚠ Dive failure"), so it reads correctly
  // in document order without a name.
  const topbarActions = document.createElement("div");
  topbarActions.className = "topbar-actions";
  // Says in words that the dive clock is running ten times faster (#163).
  // Hidden rather than empty when it is not, so the topbar does not reserve
  // a blank pill; and not a live region — a change of clock speed is the
  // diver's own doing, not a warning to announce over their action.
  //
  // On a phone the topbar has no width left for it (#259): beside the
  // status chip, I, Help and mute it pushed the buttons off a 320-412 px
  // screen. There it shows its short form, "» ×10", as a badge on the
  // status chip's top edge (diagnostic.css), out of the row's flow, so the
  // row and every button stand where they stand without it. The short form
  // is aria-hidden, shown only there; the words stay in the paragraph,
  // visually hidden there, so what is read is the same at every width and
  // on every engine (#269 pre-review: CSS alternative text for generated
  // content is missing before iOS 17.4, inside the iOS 16 floor).
  const speed = document.createElement("p");
  speed.className = "speed-chip";
  const speedShort = createElement(
    "span",
    "speed-chip-short",
    translate(locale, "wreck.hud.fastForwardShort"),
  );
  speedShort.setAttribute("aria-hidden", "true");
  speed.append(
    speedShort,
    createElement("span", "speed-chip-text", translate(locale, "wreck.hud.fastForward")),
  );
  speed.dataset.fastForwardIndicator = "true";
  speed.hidden = true;
  const chips = document.createElement("div");
  chips.className = "topbar-chips";
  chips.append(speed, status);
  const mute = document.createElement("button");
  mute.type = "button";
  mute.className = "audio-control";
  mute.setAttribute("aria-label", translate(locale, "wreck.controls.mute"));
  mute.setAttribute("aria-pressed", "false");
  mute.textContent = translate(locale, "wreck.symbol.audio");
  const gasInfo = createGasInfo(locale);
  // Legacy's touch-dive-help, the H key's button (#160).
  const help = createHelpButton(locale, "help-control", true);
  topbarActions.append(chips, gasInfo.toggle, help, mute);
  topbar.append(identity, topbarActions);

  const viewport = document.createElement("div");
  viewport.className = "wreck-viewport";
  viewport.setAttribute("data-wreck-viewport", "true");

  const hud = document.createElement("dl");
  hud.className = "wreck-hud";
  // Focused as the dive opens (#311), never in the tab order. Focusable, it
  // would take its name from its readouts, so the focused object's name
  // would change every dive-second and a screen reader would speak them all
  // again each time: the per-frame churn #137 §4.4 removed. A group with a
  // fixed name instead. The name is not a readout, so it is in the page's
  // language, as the other groups' are, and it is read from an element
  // outside the dive computer's lang="en" (#232), written once, here.
  const hudName = createElement("span", "", translate(locale, "wreck.hud.name"));
  hudName.id = "wreck-hud-name";
  hudName.hidden = true;
  hud.tabIndex = -1;
  hud.setAttribute("role", "group");
  hud.setAttribute("aria-labelledby", hudName.id);
  // The dive computer's language (#232), so a German screen reader reads its
  // English as English: the visible text is each row's only name, and lang
  // makes what is heard agree with what is shown. The location row is not
  // the dive computer's and keeps the page's language.
  hud.lang = DC;
  const unavailable = translate(DC, "wreck.value.unavailable");
  const depth = appendMetric(hud, "depth", diveComputerText("diveComputer.depth"), unavailable);
  // Legacy's ascent chevrons and rate beside the depth (#197), with the
  // direction as an arrow and the number in words' place.
  const ascentRate = appendMetric(
    hud,
    "ascentRate",
    diveComputerText("diveComputer.ascentRate"),
    unavailable,
  );
  // And legacy's six chevrons themselves (#222), a column beside the number,
  // out of the row's flow (diagnostic.css). The arrow and the number are
  // what is read; the chevrons repeat them for the eye, so assistive
  // technology skips them.
  const ascentChevrons = document.createElement("span");
  ascentChevrons.className = "ascent-chevrons";
  ascentChevrons.setAttribute("aria-hidden", "true");
  for (let index = 0; index < ASCENT_CHEVRON_COUNT; index += 1) {
    ascentChevrons.append(document.createElement("span"));
  }
  ascentRate.before(ascentChevrons);
  const time = appendMetric(hud, "time", diveComputerText("diveComputer.time"), unavailable);
  const gas = appendMetric(hud, "gas", diveComputerText("diveComputer.gas"), unavailable);
  // Which cylinder is being breathed (#163). Until this row existed the only
  // trace of a switch was the gas pressure changing, so the tests read the
  // save to learn the active index — the HUD half the issue asks for.
  const cylinder = appendMetric(
    hud,
    "cylinder",
    diveComputerText("diveComputer.cylinder"),
    unavailable,
  );
  // The rebreather's rows (#163): what src/renderer.js draws in the CCR gas
  // box in place of the open-circuit one — SP, PO2, O2, DIL, SCR. Hidden
  // until updateHud sees a loop, and the open-circuit gas row hides in
  // exchange, because on a CCR dive that row would show tanks[0], the
  // codec's placeholder cylinder, at a pressure nobody is drawing down.
  const setpoint = appendMetric(hud, "setpoint", diveComputerText("diveComputer.setpoint"), unavailable);
  const loopPo2 = appendMetric(hud, "loopPo2", diveComputerText("diveComputer.loopPo2"), unavailable);
  const oxygenCylinder = appendMetric(hud, "oxygenCylinder", diveComputerText("diveComputer.oxygenCylinder"), unavailable);
  const diluentCylinder = appendMetric(hud, "diluentCylinder", diveComputerText("diveComputer.diluentCylinder"), unavailable);
  const scrubber = appendMetric(hud, "scrubber", diveComputerText("diveComputer.scrubber"), unavailable);
  for (const value of [setpoint, loopPo2, oxygenCylinder, diluentCylinder, scrubber]) {
    setMetricHidden(value, true);
  }
  const ndl = appendMetric(hud, "ndl", diveComputerText("diveComputer.ndl"), unavailable);
  // Legacy's stop box, safety-stop half, and its hud-thirds gauge (#199):
  // shown only while there is a stop to make or a plan to keep.
  const safetyStop = appendMetric(
    hud,
    "safetyStop",
    diveComputerText("diveComputer.safetyStop"),
    unavailable,
  );
  const thirds = appendMetric(hud, "thirds", diveComputerText("diveComputer.thirds"), unavailable);
  setMetricHidden(safetyStop, true);
  setMetricHidden(thirds, true);
  const zone = appendMetric(hud, "zone", translate(locale, "wreck.hud.zone"), unavailable);
  if (zone.parentElement) {
    zone.parentElement.lang = locale;
  }

  const warning = document.createElement("p");
  warning.className = "wreck-warning";
  // Only ever the dive computer's warning text (#232).
  warning.lang = DC;
  warning.hidden = true;
  warning.setAttribute("role", "alert");
  warning.setAttribute("aria-live", "assertive");

  // Filled by updateHud from the dive state, because the number of
  // cylinders is not known here and the shell is built once. Empty and
  // hidden until there is something to switch between.
  const tanks = document.createElement("div");
  tanks.className = "wreck-tanks";
  tanks.dataset.wreckTanks = "true";
  tanks.hidden = true;
  // A group, so its name is read: a name on a plain div is not (#168).
  tanks.setAttribute("role", "group");
  tanks.setAttribute("aria-label", translate(locale, "wreck.tanks.heading"));

  const controls = document.createElement("div");
  controls.className = "wreck-controls";
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", translate(locale, "wreck.controls.heading"));
  // The D-pad (#168): arrows on a touch screen, W/A/S/D on a desktop.
  const movement = createDpadButtons(locale, prefersArrowGlyphs());
  controls.append(...movement);
  const torch = document.createElement("button");
  torch.type = "button";
  torch.className = "torch-control";
  torch.dataset.torch = "true";
  torch.setAttribute("aria-label", translate(locale, "wreck.controls.torch"));
  torch.setAttribute("aria-keyshortcuts", "T");
  torch.setAttribute("aria-pressed", "true");
  torch.textContent = translate(locale, "wreck.symbol.torch");
  controls.append(torch);
  // The F key's button. Offered only while a stop is held, as legacy shows
  // its touch-fast-forward button only then; updateHud keeps that in step.
  const fastForward = document.createElement("button");
  fastForward.type = "button";
  fastForward.className = "fast-forward-control";
  fastForward.dataset.fastForward = "true";
  fastForward.hidden = true;
  fastForward.setAttribute(
    "aria-label",
    translate(locale, "wreck.controls.fastForward"),
  );
  fastForward.setAttribute("aria-keyshortcuts", "F");
  fastForward.setAttribute("aria-pressed", "false");
  fastForward.textContent = translate(locale, "wreck.symbol.fastForward");
  controls.append(fastForward);

  const hint = createElement(
    "p",
    "controls-hint",
    translate(locale, "wreck.controls.hint"),
  );

  // The cylinder row and the hint share the bottom-left corner, so they are
  // stacked in one dock rather than both anchored there absolutely — which
  // is how the hint ended up drawn across the row at desktop widths (#163
  // review). A column cannot overlap itself; the dock's own width cap is
  // what keeps the pair clear of the D-pad on the right.
  // The rebreather row (#163): setpoint down and up, and bailout. Built
  // once — the count never changes — and shown by updateHud only while the
  // loop is breathed, which is legacy's `diveMode === 'ccr' &&
  // !ccrState.onBailout` for all three (src/touch.js
  // updateCcrDiveButtonVisibility). After a bailout there is no setpoint to
  // move and nothing left to bail out of, so the whole row goes.
  const ccr = document.createElement("div");
  ccr.className = "wreck-ccr";
  ccr.dataset.wreckCcr = "true";
  ccr.hidden = true;
  ccr.setAttribute("role", "group");
  ccr.setAttribute("aria-label", translate(locale, "wreck.controls.ccr.heading"));
  for (const [direction, labelKey, symbolKey, shortcut] of [
    ["decrease", "wreck.controls.setpoint.decrease", "wreck.symbol.setpointDown", "["],
    ["increase", "wreck.controls.setpoint.increase", "wreck.symbol.setpointUp", "]"],
  ] as const) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.setpoint = direction;
    button.setAttribute("aria-label", translate(locale, labelKey));
    button.setAttribute("aria-keyshortcuts", shortcut);
    button.textContent = translate(locale, symbolKey);
    ccr.append(button);
  }
  const bailout = document.createElement("button");
  bailout.type = "button";
  bailout.dataset.bailout = "true";
  // The name carries the consequence, because the button cannot ask for a
  // confirmation (#67) and its irreversibility has to be knowable before
  // the press rather than discovered after it.
  bailout.setAttribute("aria-label", translate(locale, "wreck.controls.bailout"));
  bailout.setAttribute("aria-keyshortcuts", "B");
  bailout.textContent = translate(locale, "wreck.controls.bailout.label");
  ccr.append(bailout);

  // Legacy's surface screen (src/renderer.js drawSurface, src/touch.js): the
  // dive waits at the surface for S, and says so (#199). Shown on every
  // layout, unlike the keyboard hint, because on a phone it is the only thing
  // that says the dive has not begun; the ↓ button is the touch S.
  const surfacePrompt = createElement(
    "p",
    "surface-prompt",
    translate(locale, "wreck.controls.surfaceDescend"),
  );
  surfacePrompt.dataset.surfacePrompt = "true";
  surfacePrompt.hidden = true;

  // The dive is not being saved (#282): a status region, empty while
  // saves are taken, so the notice is announced once as it is written.
  // Empty, not hidden, so the region is in the accessibility tree first.
  // Under the HUD in the column, so an open page makes room for it, and on
  // a phone the instructor panel's place counts it with the HUD.
  const persistence = createElement("p", "persistence-notice", "");
  persistence.dataset.persistenceNotice = "true";
  persistence.setAttribute("role", "status");

  const dock = document.createElement("div");
  dock.className = "wreck-dock";
  dock.append(surfacePrompt, hint, tanks, ccr);

  // The HUD and the gas-information panel share one column, so an open
  // page sits below the readouts rather than over them (#163).
  const column = document.createElement("div");
  column.className = "wreck-column";
  // The instructor panel takes the gas page's place, which hides it (#160).
  // Legacy's Learn button (#46, touch-dive-learn) stands at the HUD's top
  // right (diagnostic.css): the topbar has no room left on a narrow phone
  // (#259), and the dock none on a rebreather's.
  const instructor = createInstructorPanel(locale);
  column.append(hud, persistence, instructor.toggle, gasInfo.panel, instructor.panel, hudName);

  // The column above and the dock below share one flex column, so an open
  // page shrinks above the dock however many rows it wraps to (#168).
  const side = document.createElement("div");
  side.className = "wreck-side";
  side.append(column, dock);
  // The onboarding hint (#160), where legacy draws its toast. A status
  // region written only when the hint shown changes, so each is announced
  // once and nothing per frame (#138).
  const onboardingHint = createElement("p", "onboarding-hint", "");
  onboardingHint.dataset.onboardingHint = "true";
  onboardingHint.setAttribute("role", "status");

  const stopHud = trackHudHeight(hud, shell, persistence);
  const stopDock = trackDockHeight(dock, shell);
  const stopHint = trackHintBottom(onboardingHint, side, shell, [hud, persistence]);
  // The HUD under large text (#169): held at its size at 130 %, and below
  // the topbar's name and chip as they grow.
  const scaleProbe = createHudScaleProbe();
  const stopScale = trackHudTextScale(scaleProbe, shell);
  const stopFloor = trackSideFloor(topbar, [identity, chips, gasInfo.toggle, help, mute], warning, hud, shell);
  const stopHudTracking = () => {
    stopHud();
    stopDock();
    stopHint();
    stopScale();
    stopFloor();
  };

  shell.append(topbar, viewport, side, warning, onboardingHint, instructor.status, controls, scaleProbe);
  return {
    shell,
    diveComputer: hud,
    viewport,
    depth,
    time,
    gas,
    cylinder,
    setpoint,
    loopPo2,
    oxygenCylinder,
    diluentCylinder,
    scrubber,
    ndl,
    ascentRate,
    ascentChevrons,
    reducedMotion: window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null,
    safetyStop,
    thirds,
    zone,
    status,
    speed,
    warning,
    tanks,
    ccr,
    movement,
    torch,
    fastForward,
    mute,
    help,
    gasInfo,
    surfacePrompt,
    persistence,
    onboardingHint,
    instructor,
    stopHudTracking,
  };
}

/**
 * Writes the hint only when it changes, so a status region announces it
 * once. Its fade over the last half second, legacy's, is the element's
 * opacity, set apart from the text, so fading writes nothing to the region.
 */
function syncOnboardingHint(
  element: HTMLElement,
  hint: GameFrame["hint"],
  locale: SupportedLocale,
): void {
  const text = hint ? translate(locale, HINT_MESSAGES[hint.id]) : "";
  if (element.textContent !== text) {
    element.textContent = text;
  }
  const opacity = hint ? hintOpacity(hint.remainingS) : 1;
  element.style.opacity = opacity < 1 ? String(opacity) : "";
}

function updateHud(
  hud: HudElements,
  frame: Readonly<GameFrame>,
  locale: SupportedLocale,
): void {
  const { presentation, scene, fastForward } = frame;
  const activeTank = presentation.tanks[presentation.activeTankIndex];
  hud.depth.textContent = formatDepth(presentation.depthM, DC);
  hud.time.textContent = formatDuration(presentation.elapsedTimeS, DC);
  hud.gas.textContent = activeTank
    ? formatPressure(activeTank.pressureBar, DC)
    : translate(DC, "wreck.value.unavailable");
  hud.cylinder.textContent = selectCylinderText(presentation);
  // "Loop" rather than "Bailout": on a short screen held upright a hint may
  // take this row's place then, never while it reads Bailout (#258).
  hud.cylinder.parentElement?.toggleAttribute(
    "data-loop",
    presentation.ccr !== null && !presentation.ccr.onBailout,
  );
  // The control appears only while it would do something and reads as
  // pressed while the clock is sped up; the chip says the same in words.
  hud.fastForward.hidden = !fastForward.available;
  hud.fastForward.setAttribute("aria-pressed", String(fastForward.active));
  hud.speed.hidden = !fastForward.active;
  hud.surfacePrompt.hidden = !frame.awaitingDescent;
  syncLoopRows(hud, presentation, frame.awaitingDescent);
  // Legacy's "---" for the 999 "no limit" sentinel, and at most 99 (#223
  // pre-review): reachable since the dive starts at the surface. The NDL of
  // this tick, as legacy's frameCalc.ndl, not the planner's forecast (#244).
  hud.ndl.textContent = ndlText(
    presentation.ndlMin,
    DC,
    translate(DC, "wreck.value.unavailable"),
  );
  syncDiveReadouts(hud, presentation);
  syncAscentChevrons(hud, presentation.ascentRateMpm, scene.elapsedRealS);
  hud.zone.textContent = translate(locale, zoneMessageKeys[scene.zone]);
  hud.torch.setAttribute("aria-pressed", String(scene.torchOn));
  // Legacy shows its nav pad and torch button, and reads their keys, only in
  // 'diving' (touch.js touchUpdateUI, game-loop.js D6). At the surface its
  // one button is the descent, S; after the dive there are none (#223 Codex
  // round 1 and pre-review). Each button keeps its grid cell, so hiding one
  // moves no other under a thumb.
  const ended = presentation.completed || presentation.status === "failed";
  for (const button of hud.movement) {
    button.hidden =
      ended || (frame.awaitingDescent && button.dataset.control !== "descend");
  }
  hud.torch.hidden = frame.awaitingDescent || ended;
  syncTankControls(hud.tanks, presentation, locale, frame.awaitingDescent);

  const severity = selectWarning(presentation);
  const alertText = severity ? diveComputerText(warningAlertKeys[severity]) : "";
  // The glyph makes the warning legible without colour at all — in greyscale,
  // or to a reader who cannot tell the red chip from the green one. Same
  // redundant-encoding approach #39 took in the legacy client.
  // A warning in the chip is the dive computer's, in its English (#232);
  // "Simulation running" is the page's, in its language, so the chip's lang
  // follows whichever of the two it shows.
  const statusText = severity
    ? `${translate(DC, "wreck.symbol.warning")} ${diveComputerText(warningStatusKeys[severity])}`
    : translate(locale, "wreck.hud.normal");
  const statusLang = severity ? DC : locale;

  hud.warning.hidden = severity === null;
  hud.shell.classList.toggle("has-warning", severity !== null);
  // Assign only on an actual change. This runs every frame and `textContent =`
  // replaces the child nodes even when the string is identical. For the alert
  // that matters for correctness: a live region watching those mutations can
  // re-announce on every frame, so writing only real transitions keeps each
  // state change announced exactly once. For the chip it is just avoided churn.
  if (hud.warning.textContent !== alertText) {
    hud.warning.textContent = alertText;
  }
  if (hud.status.textContent !== statusText) {
    hud.status.textContent = statusText;
  }
  if (hud.status.lang !== statusLang) {
    hud.status.lang = statusLang;
  }
  // Legacy's warnCritical (#228): a caution in its amber tone, a critical
  // warning in red. The CSS adds a dashed border to the caution, so the tier
  // does not rest on colour alone.
  const tier = selectWarningTier(presentation) ?? "";
  for (const element of [hud.warning, hud.status]) {
    if ((element.dataset.tier ?? "") !== tier) {
      if (tier) {
        element.dataset.tier = tier;
      } else {
        delete element.dataset.tier;
      }
    }
  }
}

/**
 * The cylinder row's text (#163): which cylinder, and what is in it.
 *
 * A closed-circuit dive breathes the loop, not a cylinder, and `tanks[0]`
 * on such a dive is only the codec's required placeholder — showing it as
 * "1 · 21 % O₂" would name a cylinder nobody is breathing. After a bailout
 * the model breathes the diluent cylinder open-circuit
 * (breathingSourceForState), and a save can resume in that state, so the
 * row says so rather than still naming the loop (#163 review round 1). The
 * loop's own rows (setpoint, loop PO₂, scrubber) are the CCR slice of #163.
 */
function selectCylinderText(presentation: Readonly<PresentationState>): string {
  if (presentation.ccr) {
    return diveComputerText(
      presentation.ccr.onBailout
        ? "diveComputer.cylinder.bailout"
        : "diveComputer.cylinder.loop",
    );
  }
  const activeTank = presentation.tanks[presentation.activeTankIndex];
  if (!activeTank) {
    return translate(DC, "wreck.value.unavailable");
  }
  return diveComputerText("diveComputer.cylinder.value")
    .replace("{n}", String(activeTank.index + 1))
    .replace("{gas}", formatGasFraction(activeTank.gas.oxygenFraction, DC));
}

/**
 * The rebreather's HUD rows and its control row, kept in step with the dive
 * state (#163).
 *
 * On a closed-circuit dive the five loop rows show and the open-circuit gas
 * row hides; on open circuit it is the other way round. The control row
 * follows legacy's `diveMode === 'ccr' && !ccrState.onBailout`, plus the
 * failed-dive rule every in-dive control here follows: a setpoint on a
 * failed dive moves nothing, and DiveModel refuses it anyway.
 */
function syncLoopRows(
  hud: HudElements,
  presentation: Readonly<PresentationState>,
  awaitingDescent: boolean,
): void {
  const { ccr, status } = presentation;
  const loopRows = [
    hud.setpoint,
    hud.loopPo2,
    hud.oxygenCylinder,
    hud.diluentCylinder,
    hud.scrubber,
  ];
  setMetricHidden(hud.gas, ccr !== null);
  for (const row of loopRows) {
    setMetricHidden(row, ccr === null);
  }
  // Legacy shows the loop's buttons only in 'diving' (touch.js
  // updateCcrDiveButtonVisibility): not while the dive waits at the
  // surface, nor once it has ended (#223 pre-review).
  hud.ccr.hidden =
    ccr === null ||
    ccr.onBailout ||
    status === "failed" ||
    presentation.completed ||
    awaitingDescent;
  if (!ccr) {
    return;
  }
  hud.setpoint.textContent = formatPartialPressure(ccr.targetPo2Bar, DC);
  // The rows legacy draws in its danger tone with the ⚠ prefix
  // (src/renderer.js drawDiveComputer, CCR branch — hudDangerPrefix()), so a
  // reading past its limit says so in the glyph and not only in colour
  // (#163 review round 2 on PR #182).
  // The two cylinder rows show whole bar, as legacy draws them
  // (`Math.round(ccrState.o2CylPressure) + ' bar'`), because the danger
  // rule reads the rounded value: showing 29.6 bar beside a rule that
  // counts it as 30 put an unmarked reading under the threshold on screen
  // (#163 review round 4 on PR #182).
  const danger = selectLoopRowDanger(ccr);
  writeLoopRow(
    hud.loopPo2,
    formatPartialPressure(ccr.actualPo2Bar, DC),
    danger.loopPo2,
  );
  writeLoopRow(
    hud.oxygenCylinder,
    formatPressure(Math.round(ccr.oxygenCylinderPressureBar), DC),
    danger.oxygenCylinder,
  );
  writeLoopRow(
    hud.diluentCylinder,
    formatPressure(Math.round(ccr.diluentCylinderPressureBar), DC),
    danger.diluentCylinder,
  );
  writeLoopRow(
    hud.scrubber,
    formatWholeMinutes(ccr.scrubberRemainingS, DC),
    danger.scrubber,
  );
}

function writeLoopRow(
  value: HTMLElement,
  text: string,
  danger: boolean,
): void {
  const next = danger
    ? `${translate(DC, "wreck.symbol.warning")} ${text}`
    : text;
  if (value.textContent !== next) {
    value.textContent = next;
  }
  const row = value.parentElement;
  if (row) {
    row.toggleAttribute("data-danger", danger);
  }
}

/**
 * Legacy's ascent chevrons (#222, src/app/ascent-chevrons.ts): the count, the
 * tone and the direction as attributes the stylesheet draws, and each
 * chevron lit or not. Past 18 m/min they blink, on the scene's real time, so
 * a pinned clock pins them.
 */
function syncAscentChevrons(
  hud: HudElements,
  ascentRateMpm: number,
  elapsedRealS: number,
): void {
  const chevrons = ascentChevrons(
    ascentRateMpm,
    elapsedRealS,
    hud.reducedMotion?.matches ?? false,
  );
  const element = hud.ascentChevrons;
  element.dataset.count = String(chevrons.count);
  element.dataset.tier = chevrons.tier;
  element.dataset.direction = chevrons.direction;
  element.toggleAttribute("data-blinked-off", chevrons.blinkedOff);
  Array.from(element.children).forEach((chevron, index) => {
    chevron.toggleAttribute("data-lit", index < chevrons.count && !chevrons.blinkedOff);
  });
}

/**
 * The ascent rate, the safety stop and the rule of thirds (#197, #199).
 *
 * - The rate: legacy's chevrons point up or down past 0.5 m/min and carry
 *   `Math.round(|ascentRate|)` beside them (src/renderer.js
 *   drawDiveComputer); here the arrow is the chevron. Past 9 m/min up, the
 *   row carries the ⚠ as the fast-ascent warning speaks.
 * - The safety stop: legacy's stop box while a stop is owed and not done,
 *   the nominal 5 m with the planned minutes, then the countdown, paused
 *   outside the band, then Complete. While there is a ceiling the row is
 *   legacy's DECO STOP instead, with the first stop of the schedule when
 *   there is one.
 * - The rule of thirds: legacy's hud-thirds, the phase and the gas left
 *   against the plan, while under an overhead. The reserve third carries the
 *   ⚠, as legacy draws it in its danger tone.
 */
function syncDiveReadouts(
  hud: HudElements,
  presentation: Readonly<PresentationState>,
): void {
  const rate = presentation.ascentRateMpm;
  const rateText =
    rate > 0.5
      ? diveComputerText("diveComputer.ascentRate.up").replace("{rate}", formatVerticalRate(rate, DC))
      : rate < -0.5
        ? diveComputerText("diveComputer.ascentRate.down").replace("{rate}", formatVerticalRate(rate, DC))
        : formatVerticalRate(0, DC);
  writeLoopRow(hud.ascentRate, rateText, rate > FAST_ASCENT_RATE_MPM);

  // One row, legacy's stop box: the decompression stop while there is a
  // ceiling on this tick, else the safety stop (selectDecoStop and
  // selectSafetyStop decide which, from the model's own ceiling).
  const deco = presentation.decoStop;
  const stop = presentation.safetyStop;
  const stopRow = hud.safetyStop.parentElement;
  const stopTerm = stopRow?.querySelector("dt");
  const stopLabel = diveComputerText(
    deco !== null ? "diveComputer.decoStop" : "diveComputer.safetyStop",
  );
  if (stopTerm && stopTerm.textContent !== stopLabel) {
    stopTerm.textContent = stopLabel;
  }
  setMetricHidden(hud.safetyStop, deco === null && stop === null);
  if (deco !== null) {
    // The title alone without a schedule, as legacy draws it.
    const first = deco.firstStop;
    writeLoopRow(
      hud.safetyStop,
      first === null
        ? ""
        : diveComputerText("diveComputer.decoStop.value")
            .replace("{depth}", formatDepth(first.depthM, DC))
            .replace("{duration}", formatWholeMinutes(first.durationMin * 60, DC)),
      false,
    );
    stopRow?.setAttribute("data-phase", "deco");
  } else if (stop !== null) {
    // Legacy floors the countdown's minutes and seconds.
    const duration =
      stop.phase === "complete"
        ? ""
        : stop.phase === "planned"
          ? formatWholeMinutes(stop.remainingS, DC)
          : formatDuration(Math.floor(stop.remainingS), DC);
    writeLoopRow(
      hud.safetyStop,
      diveComputerText(safetyStopPhaseKeys[stop.phase])
        .replace("{depth}", formatDepth(stop.targetDepthM, DC))
        .replace("{duration}", duration),
      false,
    );
    hud.safetyStop.parentElement?.setAttribute("data-phase", stop.phase);
  }

  const thirds = presentation.ruleOfThirds;
  setMetricHidden(hud.thirds, thirds === null);
  if (thirds !== null) {
    writeLoopRow(
      hud.thirds,
      diveComputerText(thirdsPhaseKeys[thirds.phase]).replace(
        "{percent}",
        formatPercent(thirds.percent / 100, DC),
      ),
      thirds.phase === "reserve",
    );
    hud.thirds.parentElement?.setAttribute("data-phase", thirds.phase);
  }
}

function bindLoopControls(
  container: HTMLElement,
  controller: GameController,
): void {
  bindPress(container, "button", (button) => {
    if (button.dataset.setpoint) {
      controller.adjustSetpoint(
        button.dataset.setpoint === "increase"
          ? CCR_SETPOINT_STEP_BAR
          : -CCR_SETPOINT_STEP_BAR,
      );
    } else if (button.dataset.bailout) {
      controller.bailOut();
    }
  });
}

/**
 * The cylinder buttons, kept in step with the dive state (#163).
 *
 * Shown only when a switch is something the model would accept, which is what
 * the issue means by "controls appear only when the dive state allows them,
 * as in legacy": CCR breathes a loop and src/core/dive-model.ts refuses a gas
 * switch outright, and a single-cylinder dive has nothing to switch to.
 *
 * The buttons are created once and thereafter only have their attributes
 * updated. Rebuilding them every frame would throw away focus sixty times a
 * second, which is the same defect the setup screen's focusKeyOf exists to
 * avoid — and here there would be no re-render to restore it from.
 */
function syncTankControls(
  container: HTMLElement,
  presentation: Readonly<PresentationState>,
  locale: SupportedLocale,
  awaitingDescent: boolean,
): void {
  const { tanks, ccr, status } = presentation;
  // Gone once the dive has failed, as legacy takes its touch UI away outside
  // `gameState === 'diving'`. DiveModel.switchGas refuses a switch on a
  // failed dive, so leaving the buttons enabled offered an action that could
  // not happen (#163 review) — the issue's "controls appear only when the
  // dive state allows them" covers this as much as it covers CCR.
  // Nor at the surface before the dive, nor once it has ended: legacy's
  // cylinder buttons sit in touch-dive, shown only in 'diving' (#223
  // pre-review).
  container.hidden =
    status === "failed" ||
    presentation.completed ||
    awaitingDescent ||
    ccr !== null ||
    tanks.length <= 1;
  if (container.hidden) {
    return;
  }

  if (container.childElementCount !== tanks.length) {
    container.replaceChildren(
      ...tanks.map((tank) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "wreck-tank";
        button.dataset.tank = String(tank.index);
        // The digit is the key that does the same thing, so the two read as
        // one control rather than two ways in that happen to agree.
        button.textContent = String(tank.index + 1);
        button.setAttribute("aria-keyshortcuts", String(tank.index + 1));
        return button;
      }),
    );
  }

  tanks.forEach((tank, position) => {
    const button = container.children[position];
    if (!(button instanceof HTMLButtonElement)) {
      return;
    }
    button.setAttribute("aria-pressed", String(tank.active));
    // Empty cylinders only. The active one stays enabled: the model treats a
    // switch to it as a no-op, and disabling it would read as "broken"
    // rather than "already breathing this".
    button.disabled = tank.gasRemainingL <= 0;
    button.setAttribute(
      "aria-label",
      translate(locale, "wreck.tanks.select")
        .replace("{n}", String(tank.index + 1))
        .replace("{gas}", formatGasFraction(tank.gas.oxygenFraction, locale))
        .replace("{pressure}", formatPressure(tank.pressureBar, locale)),
    );
  });
}

function bindTankControls(
  container: HTMLElement,
  controller: GameController,
): void {
  // Delegated, because the buttons do not exist when this runs — the first
  // frame builds them. A listener per button would have to be rebound.
  bindPress(container, "[data-tank]", (button) => {
    const index = button.dataset.tank;
    if (index !== undefined) {
      controller.requestTankSwitch(Number.parseInt(index, 10));
    }
  });
}

// Stable identity for each HUD metric, independent of render order.
//
// #137 §4.4.1 was that the narrow layout hid NDL, a safety-relevant readout,
// via `.wreck-hud div:nth-child(4)`. Moving that rule to nth-child(5) fixes
// today's order but keeps the fragility: reorder the metrics and the media
// query silently hides whichever one now sits fifth. The CSS names the metric
// it means instead, so the rule cannot drift away from its intent.
type HudMetric =
  | "depth"
  | "time"
  | "gas"
  | "cylinder"
  | "setpoint"
  | "loopPo2"
  | "oxygenCylinder"
  | "diluentCylinder"
  | "scrubber"
  | "ndl"
  | "ascentRate"
  | "safetyStop"
  | "thirds"
  | "zone";

// Hides the whole row — term and value — of a metric, given the value
// element appendMetric returned. `.wreck-hud div[hidden]` in the stylesheet
// makes the attribute win over the row's display: flex.
function setMetricHidden(value: HTMLElement, hidden: boolean): void {
  const row = value.parentElement;
  if (row) {
    row.hidden = hidden;
  }
}

// Whether the stylesheet draws `element`: one it keeps only for a screen
// reader is 1x1 and clipped (the visually hidden pattern, #258, #339).
function isDrawn(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect();
  return box.width > 1 && box.height > 1;
}

function appendMetric(
  list: HTMLDListElement,
  metric: HudMetric,
  label: string,
  unavailable: string,
): HTMLElement {
  const group = document.createElement("div");
  group.dataset.hudMetric = metric;
  const term = document.createElement("dt");
  const value = document.createElement("dd");
  term.textContent = label;
  value.textContent = unavailable;
  group.append(term, value);
  list.append(group);
  return value;
}

// A screen, as the game over is, not a live region (#311): an alert created
// already filled is not reliably announced, and one with focus inside it is
// announced twice. Focus on its heading is what says the screen changed.
function renderStartError(root: HTMLElement, locale: SupportedLocale): void {
  const error = document.createElement("section");
  error.className = "start-error";
  error.dataset.startError = "true";
  error.setAttribute("aria-labelledby", "start-error-heading");
  const heading = document.createElement("h1");
  heading.id = "start-error-heading";
  heading.tabIndex = -1;
  heading.textContent = translate(locale, "wreck.error.heading");
  const reload = document.createElement("button");
  reload.type = "button";
  reload.textContent = translate(locale, "wreck.error.retry");
  reload.addEventListener("click", () => location.reload());
  error.append(heading, reload);
  root.replaceChildren(error);
  heading.focus();
}

function createElement<K extends keyof HTMLElementTagNameMap>(
  tagName: K,
  className: string,
  text: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tagName);
  element.className = className;
  element.textContent = text;
  return element;
}
