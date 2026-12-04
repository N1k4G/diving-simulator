import { describe, expect, it } from "vitest";

import {
  debriefingBackAction,
  diveBackAction,
  type DiveBackAction,
  type DiveOverlays,
} from "../../src/app/back-policy";
import { instructorPanelShown } from "../../src/app/instructor-panel";
import { BackHandlerStack } from "../../src/platform/back-handlers";

// The platform's back (#296, #137 A6): the handlers the app registers, asked
// newest first, and what back does over a dive.

describe("the back handlers, asked newest first (#296)", () => {
  it("leaves a back no handler takes to the platform", () => {
    const stack = new BackHandlerStack();
    expect(stack.back()).toBe(false);
    stack.onBack(() => false);
    expect(stack.back()).toBe(false);
  });

  it("asks the newest first, and one that passes leaves it to the one before", () => {
    const stack = new BackHandlerStack();
    const asked: string[] = [];
    const handler = (name: string, handles: boolean) => () => {
      asked.push(name);
      return handles;
    };
    stack.onBack(handler("screen", true));
    stack.onBack(handler("overlay", false));
    stack.onBack(handler("top", true));
    expect(stack.back()).toBe(true);
    expect(asked).toEqual(["top"]);
    asked.length = 0;
    const removeTop = stack.onBack(handler("newest", false));
    removeTop();
    expect(stack.back()).toBe(true);
    expect(asked).toEqual(["top"]);
  });

  it("removes only the registration it was returned for, and only once", () => {
    const stack = new BackHandlerStack();
    let count = 0;
    const handler = () => {
      count += 1;
      return false;
    };
    const first = stack.onBack(handler);
    stack.onBack(handler);
    expect(stack.size).toBe(2);
    first();
    first();
    expect(stack.size).toBe(1);
    stack.back();
    expect(count).toBe(1);
  });

  it("does not ask a handler removed by one asked before it", () => {
    const stack = new BackHandlerStack();
    let screenAsked = false;
    const removeScreen = stack.onBack(() => {
      screenAsked = true;
      return true;
    });
    // A screen that goes as back is pressed, and leaves the back unhandled.
    stack.onBack(() => {
      removeScreen();
      return false;
    });
    expect(stack.back()).toBe(false);
    expect(screenAsked).toBe(false);
  });
});

const NOTHING_OPEN: DiveOverlays = { help: false, drill: null, gasPage: false, instructorPanel: false };

describe("back over a dive (#296)", () => {
  it.each<[Partial<DiveOverlays>, DiveBackAction]>([
    [{}, "pause"],
    [{ help: true }, "close-help"],
    [{ gasPage: true }, "close-gas-page"],
    [{ instructorPanel: true }, "close-instructor"],
    [{ drill: "overlay" }, "hold-drill"],
    [{ drill: "debrief" }, "end-drill-debrief"],
    [{ help: true, gasPage: true, instructorPanel: true }, "close-help"],
    [{ gasPage: true, instructorPanel: true }, "close-gas-page"],
    [{ drill: "overlay", gasPage: true }, "hold-drill"],
    [{ drill: "debrief", gasPage: true }, "end-drill-debrief"],
    [{ help: true, drill: "overlay" }, "close-help"],
  ])("with %o open: %s", (open, action) => {
    expect(diveBackAction({ ...NOTHING_OPEN, ...open })).toBe(action);
  });

  // The help over a gas page over the instructor panel, which neither lets
  // be drawn (instructorPanelShown): back takes them off in that order, then
  // pauses, and never leaves the dive.
  it("closes the help, then the gas page, then the panel, then pauses", () => {
    let help = true;
    let gasPage = true;
    let instructorOn = true;
    const actions: DiveBackAction[] = [];
    for (let press = 0; press < 4; press += 1) {
      const action = diveBackAction({
        help,
        drill: null,
        gasPage,
        instructorPanel: instructorPanelShown(instructorOn, true, { help, gasInfo: gasPage }),
      });
      actions.push(action);
      if (action === "close-help") help = false;
      if (action === "close-gas-page") gasPage = false;
      if (action === "close-instructor") instructorOn = false;
      if (action === "pause") help = true;
    }
    expect(actions).toEqual(["close-help", "close-gas-page", "close-instructor", "pause"]);
    expect(help).toBe(true);
  });

  it("pauses where the panel is on but not drawn, as before the descent", () => {
    expect(
      diveBackAction({ ...NOTHING_OPEN, instructorPanel: instructorPanelShown(true, false, { help: false, gasInfo: false }) }),
    ).toBe("pause");
  });
});

// The setup screen is the start destination: back leaves the app only from
// it and the gate, and the screens after a dive lead back to it (#296).
describe("back on the debriefing (#296)", () => {
  it("closes its help first, then dives again, to the setup screen", () => {
    expect(debriefingBackAction(true)).toBe("close-help");
    expect(debriefingBackAction(false)).toBe("dive-again");
  });
});
