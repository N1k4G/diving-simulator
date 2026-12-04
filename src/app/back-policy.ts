// What the platform's back does on the dive screen (#296, #137 A6). Legacy
// has no back; its Escape closes the help and the gas pages (src/state.js
// 182–187), and that is what back does first here too.
import type { DrillFrame } from "./game-controller";

/** What stands over the dive as back is pressed. */
export interface DiveOverlays {
  /** The help overlay: the client's pause under water (helpPausesDive). */
  readonly help: boolean;
  /** A training drill's dialog, by its phase. */
  readonly drill: DrillFrame["phase"] | null;
  /** A gas page is open. */
  readonly gasPage: boolean;
  /** The instructor panel is drawn (instructorPanelShown). */
  readonly instructorPanel: boolean;
}

export type DiveBackAction =
  /** As its Close, Escape, H or ?. */
  | "close-help"
  /** A drill's decision is answered: back does nothing, as Escape does not. */
  | "hold-drill"
  /** As its Continue or a tap outside it. */
  | "end-drill-debrief"
  /** As Escape. */
  | "close-gas-page"
  /** As L or its Learn button. */
  | "close-instructor"
  /** Nothing is open: the help, which stops the dive under water. */
  | "pause";

/**
 * The topmost of what is open closes first, and with nothing open back
 * opens the pause, so back never leaves a dive. The help and a drill's dialog
 * are modal, over everything; neither opens while the other is open (the help
 * stops the dive, so no drill starts, and a drill takes the keys and leaves
 * the help's button inert), and the help comes first should both be. The gas
 * page stands over the instructor panel, which is not drawn under it.
 */
export function diveBackAction(open: Readonly<DiveOverlays>): DiveBackAction {
  if (open.help) return "close-help";
  if (open.drill === "overlay") return "hold-drill";
  if (open.drill === "debrief") return "end-drill-debrief";
  if (open.gasPage) return "close-gas-page";
  if (open.instructorPanel) return "close-instructor";
  return "pause";
}

/**
 * Back on the debriefing: its help closes first, and with none open back is
 * Dive again, to the setup screen, the start destination, where back leaves
 * the app (#296). The game over's back is its Retry, with nothing over it.
 */
export function debriefingBackAction(helpOpen: boolean): "close-help" | "dive-again" {
  return helpOpen ? "close-help" : "dive-again";
}
