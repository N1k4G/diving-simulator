const { expect, test } = require('./helpers/pinned-seed.cjs');
const {
  acceptSafetyGate,
  beginDescent,
  descendTo,
  expectSetupWithoutGate,
  openWithClearedStorage,
  startDiveByKeyboard,
  startDiveByTouch,
} = require('./helpers/start-dive.cjs');

// In-dive controls (#163). This first slice is the cylinder switch: keys 1-6
// and a button per cylinder, mirroring src/game-loop.js TASK-019.
//
// The save is read rather than the HUD in several places below, because the
// active cylinder has no readout of its own yet — the gas metric shows the
// active cylinder's pressure, which is a proxy, and the authoritative index
// lives in the model. That gap is the HUD half of #163.

const SAVE_KEY = 'diving-simulator.save-game';

// A save of the dive under way. The dive waits at the surface for S (#199)
// and is saved there too, with no time on its clock; the codec rightly
// refuses such a save once a spec has drawn gas from it, so the specs edit
// one from a dive that has begun.
const persistedSave = (page) =>
  page
    .waitForFunction((key) => {
      const raw = window.localStorage.getItem(key);
      const saved = raw === null ? null : JSON.parse(raw);
      return saved !== null && saved.state.elapsedTimeS > 0 ? saved : null;
    }, SAVE_KEY)
    .then((handle) => handle.jsonValue());

/**
 * A two-cylinder technical dive. Both cylinders are air — the comment here
 * used to claim the second was 50%, which the helper never configured
 * (#163 review). What it does configure is 250 bar on the second, so the two
 * are distinguishable by the gas readout without an active-cylinder display.
 * Both have gas, so both are switchable.
 */
async function configureTwoCylinderTec(page) {
  await page.locator('[data-setup-group=mode] [data-setup-option=tec]').check();
  await page.locator('[data-setup-option=tec]').evaluate((el) => el.blur());
  await page.locator('[data-setup-tank-add]').click();
  await page.locator('[data-setup-tab="1"]').click();
  // Second cylinder to 250 bar, so the two readouts cannot be confused.
  for (let i = 0; i < 5; i += 1) await page.keyboard.press('PageUp');
  await expect(page.locator('[data-setup-value=pressure]')).toContainText('250');
}

async function startTwoCylinderDive(page) {
  await openWithClearedStorage(page);
  await acceptSafetyGate(page);
  await configureTwoCylinderTec(page);
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  // The cylinder buttons wait at the surface, as legacy's touch-dive group
  // shows only in 'diving' (#223 pre-review).
  await expect(page.locator('[data-wreck-tanks]')).toBeHidden();
  await descendTo(page, 1);
  await expect(page.locator('[data-wreck-tanks] button')).toHaveCount(2);
}

async function startThreeCylinderDive(page) {
  await openWithClearedStorage(page);
  await acceptSafetyGate(page);
  await page.locator('[data-setup-group=mode] [data-setup-option=tec]').check();
  await page.locator('[data-setup-option=tec]').evaluate((el) => el.blur());
  await page.locator('[data-setup-tank-add]').click();
  await page.locator('[data-setup-tank-add]').click();
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await descendTo(page, 1);
  await expect(page.locator('[data-wreck-tanks] button')).toHaveCount(3);
}

test('a cylinder can be chosen with its digit key', async ({ page }) => {
  // src/game-loop.js TASK-019 binds 1-6 during the dive.
  await startTwoCylinderDive(page);

  await expect(page.locator('[data-tank="0"]')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('2');

  await expect(page.locator('[data-tank="1"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-tank="0"]')).toHaveAttribute('aria-pressed', 'false');

  const saved = await savedStateWhere(page, (state) => state.activeTankIndex === 1);
  expect(saved.state.activeTankIndex).toBe(1);
  // The model records the switch as an event, which is what the parity trace
  // compares. One switch, one event.
  const switches = saved.state.events.filter((e) => e.type === 'gas-switch');
  expect(switches).toHaveLength(1);
  expect(switches[0].tankIndex).toBe(1);
});

test('a cylinder can be chosen with its button, reaching the same state', async ({ page }) => {
  // The DoD asks for keyboard and pointer to produce the same authoritative
  // action, not merely a similar one.
  await startTwoCylinderDive(page);
  await page.locator('[data-tank="1"]').click();

  await expect(page.locator('[data-tank="1"]')).toHaveAttribute('aria-pressed', 'true');
  const saved = await savedStateWhere(page, (state) => state.activeTankIndex === 1);
  expect(saved.state.activeTankIndex).toBe(1);
  expect(saved.state.events.filter((e) => e.type === 'gas-switch')).toHaveLength(1);
});

test('the switch applies before the next simulation step', async ({ page }) => {
  // Pressing immediately after the canvas appears: the first whole-second
  // step has not run yet. The switch has to be visible anyway, because it is
  // applied when pressed rather than sampled at the next step.
  await startTwoCylinderDive(page);
  await page.keyboard.press('2');

  await expect(page.locator('[data-tank="1"]')).toHaveAttribute('aria-pressed', 'true');
});

test('a second press in the same second does not swallow the first switch', async ({ page }) => {
  // #163 review. The request used to sit in a single latest-value slot until
  // the next whole-second step, so a second press inside that second
  // overwrote the first and the intermediate switch never happened at all —
  // one event where the diver made two decisions.
  //
  // Three cylinders, because the review's own example (2 then an
  // out-of-range 6) can no longer reach the slot: the controller now binds
  // only as many digits as there are cylinders, so 6 is not a dive key on a
  // two-cylinder dive. The general case it named is the one still worth
  // pinning, and it is the one that survives that gate.
  await startThreeCylinderDive(page);

  await page.keyboard.press('2');
  await page.keyboard.press('3');

  await expect(page.locator('[data-tank="2"]')).toHaveAttribute('aria-pressed', 'true');
  const saved = await savedStateWhere(page, (state) => state.activeTankIndex === 2);
  expect(saved.state.activeTankIndex).toBe(2);

  // Both decisions are recorded, in order. The old design produced only the
  // second, because the first was overwritten before any step read it.
  const switches = saved.state.events.filter((e) => e.type === 'gas-switch');
  expect(switches.map((e) => e.tankIndex)).toEqual([1, 2]);
});

test('a digit beyond the cylinder count is not a dive key', async ({ page }) => {
  // Legacy iterates to tankCount, not to six (game-loop.js TASK-019), so on
  // a two-cylinder dive `3` names nothing and the client leaves the key
  // alone rather than claiming and discarding it.
  await startTwoCylinderDive(page);
  // A save written before the press, so the one read below is written after
  // it rather than being the save that preceded it (#207).
  const savedAtS = (await persistedSave(page)).state.elapsedTimeS;
  await page.keyboard.press('3');

  await expect(page.locator('[data-tank="0"]')).toHaveAttribute('aria-pressed', 'true');
  const saved = await savedStateWhere(page, (state) => state.elapsedTimeS > savedAtS);
  expect(saved.state.elapsedTimeS).toBeGreaterThan(savedAtS);
  expect(saved.state.events.filter((e) => e.type === 'gas-switch')).toHaveLength(0);
});

test('an empty cylinder is offered but cannot be breathed', async ({ page }) => {
  // The model refuses a switch to a cylinder with no gas
  // (applyGasSwitchIntent), matching legacy's `tanks[i].gasRemaining > 0`.
  // The button stays visible and says why through its disabled state rather
  // than vanishing, so the cylinder does not silently disappear mid-dive.
  await openWithClearedStorage(page);
  await acceptSafetyGate(page);
  await page.locator('[data-setup-group=mode] [data-setup-option=tec]').check();
  await page.locator('[data-setup-option=tec]').evaluate((el) => el.blur());
  await page.locator('[data-setup-tank-add]').click();
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await beginDescent(page);

  // Empty the second cylinder in the saved dive, then resume it.
  const saved = await persistedSave(page);
  saved.state.tanks[1].gasRemainingL = 0;
  await page.goto('/dist/');
  await page.evaluate(
    ([key, value]) => window.localStorage.setItem(key, value),
    [SAVE_KEY, JSON.stringify(saved)],
  );
  // Read as the page opens, on the setup screen without the gate,
  // accepted earlier in this context (#305).
  await page.reload();
  await expectSetupWithoutGate(page);
  await page.locator('[data-resume-continue]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();

  await expect(page.locator('[data-tank="1"]')).toBeDisabled();
  await page.keyboard.press('2');
  await expect(page.locator('[data-tank="0"]')).toHaveAttribute('aria-pressed', 'true');
});

test('a failed two-cylinder dive ends on the game-over screen', async ({ page }) => {
  // DiveModel.switchGas refuses a switch once failure.reason is set, so
  // leaving the buttons enabled offered an action that could not happen, and
  // the digit keys were still claimed with preventDefault (#163 review).
  // Legacy takes its touch UI away outside `gameState === 'diving'`.
  await startTwoCylinderDive(page);
  const saved = await persistedSave(page);

  // A failed state the codec will accept: isEventHistory wants exactly one
  // failure event, last in the list, with the same reason as failure.reason.
  saved.state.failure.reason = 'out-of-gas';
  saved.state.events.push({
    type: 'failure',
    elapsedTimeS: saved.state.elapsedTimeS,
    failureReason: 'out-of-gas',
  });

  await page.goto('/dist/');
  await page.evaluate(
    ([key, value]) => window.localStorage.setItem(key, value),
    [SAVE_KEY, JSON.stringify(saved)],
  );
  // Read as the page opens, on the setup screen without the gate,
  // accepted earlier in this context (#305).
  await page.reload();
  await expectSetupWithoutGate(page);
  await page.locator('[data-resume-continue]').click();
  // A failed dive now ends on the game-over screen (#159), which replaces the
  // dive view on its first frame, so there is no canvas left to wait for.
  await page.locator('[data-game-over]').waitFor();

    // A failed dive ends on the game-over screen (#159), so the controls this
    // test used to look for no longer exist to be hidden. What it checks now
    // is that this mode's failure lands there and clears its save.
    await expect(page.locator('[data-game-over]')).toBeVisible();
    await expect(page.locator('[data-game-over-reason]')).toHaveText('Out of gas');
    expect(await page.evaluate((key) => window.localStorage.getItem(key), SAVE_KEY)).toBeNull();
});

test('the dive clock runs three times faster than real time, as legacy', async ({ page }) => {
  // #195: src/constants.js TIME_ACCELERATION. Measured in the page between
  // two changes of the save's dive time, fifteen dive seconds apart, against
  // the real time the controller counts: each animation frame's interval,
  // capped at 0.1 s as the controller and legacy's gameLoop() cap it. The
  // poll runs on the same animation frames, so a slow frame is capped in
  // both and the ratio is 3 up to a frame at either end (#196 pre-review:
  // uncapped wall time only bounded it from below).
  await openWithClearedStorage(page);
  await acceptSafetyGate(page);
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  // The clock waits at the surface until S (#199).
  await beginDescent(page);

  const diveSecondsPerRealSecond = await page.evaluate(
    (key) =>
      new Promise((resolve) => {
        let last = null;
        let first = null;
        let previousMs = null;
        let countedRealS = 0;
        const poll = (nowMs) => {
          if (previousMs !== null && first !== null) {
            countedRealS += Math.min(0.1, (nowMs - previousMs) / 1000);
          }
          previousMs = nowMs;
          const raw = window.localStorage.getItem(key);
          const elapsedS = raw === null ? null : JSON.parse(raw).state.elapsedTimeS;
          if (elapsedS !== null && elapsedS !== last) {
            if (last !== null && first === null) {
              first = { elapsedS };
            } else if (first !== null && elapsedS >= first.elapsedS + 15) {
              resolve((elapsedS - first.elapsedS) / countedRealS);
              return;
            }
            last = elapsedS;
          }
          requestAnimationFrame(poll);
        };
        requestAnimationFrame(poll);
      }),
    SAVE_KEY,
  );
  expect(diveSecondsPerRealSecond).toBeGreaterThan(2.8);
  expect(diveSecondsPerRealSecond).toBeLessThan(3.2);
});

test('a single-cylinder dive shows no cylinder row', async ({ page }) => {
  // Nothing to switch between. Legacy shows the slots only where the mode
  // has more than one cylinder.
  await openWithClearedStorage(page);
  await startDiveByKeyboard(page);
  await page.locator('[data-renderer=pixi] canvas').waitFor();

  await expect(page.locator('[data-wreck-tanks]')).toBeHidden();
});

test('a closed-circuit dive shows no cylinder row', async ({ page }) => {
  // CCR breathes a loop, and applyGasSwitchIntent refuses a gas switch
  // outright while ccr is set. Offering the control would be offering
  // something the model will not do.
  await openWithClearedStorage(page);
  await acceptSafetyGate(page);
  await page.locator('[data-setup-group=mode] [data-setup-option=ccr]').check();
  await expect(page.locator('[data-setup-stepper=setpoint]')).toBeVisible();
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();

  await expect(page.locator('[data-wreck-tanks]')).toBeHidden();
});

/**
 * Every button a diver can press during the dive, other than the cylinders.
 * Kept as one list so a control added later is covered by the overlap check
 * without anyone remembering to extend it.
 */
async function otherControlBoxes(page) {
  const boxes = [];
  for (const handle of await page
    .locator('.wreck-controls button, .controls-hint, .wreck-warning:not([hidden])')
    .all()) {
    const box = await handle.boundingBox();
    if (box && box.width > 0 && box.height > 0) boxes.push(box);
  }
  return boxes;
}

async function expectNoOverlapWithOtherControls(
  page,
  selector = '[data-wreck-tanks] button',
) {
  const others = await otherControlBoxes(page);
  expect(others.length).toBeGreaterThan(0);

  for (const handle of await page.locator(selector).all()) {
    const tank = await handle.boundingBox();
    const label =
      (await handle.getAttribute('data-tank')) ?? (await handle.getAttribute('aria-label'));
    if (!tank) continue;
    for (const other of others) {
      const dx = Math.min(tank.x + tank.width, other.x + other.width) -
        Math.max(tank.x, other.x);
      const dy = Math.min(tank.y + tank.height, other.y + other.height) -
        Math.max(tank.y, other.y);
      expect(
        dx <= 0 || dy <= 0,
        `control ${label} overlaps another control by ${Math.round(dx)}x${Math.round(dy)}px`,
      ).toBe(true);
    }
  }
}

async function startSixCylinderDive(page, acceptGate = acceptSafetyGate) {
  await openWithClearedStorage(page);
  await acceptGate(page);
  await page.locator('[data-setup-group=mode] [data-setup-option=tec]').check();
  for (let i = 0; i < 5; i += 1) {
    await page.locator('[data-setup-tank-add]').click();
  }
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  // Under water, where the gas-information pages and the cylinder buttons
  // are offered.
  await descendTo(page, 1);
  await expect(page.locator('[data-wreck-tanks] button')).toHaveCount(6);
}

test('no cylinder button overlaps another control at desktop width', async ({ page }) => {
  // The narrow case is the one that broke, but the row is laid out by the
  // same rule at both widths, so both are asserted.
  await startSixCylinderDive(page);
  await expectNoOverlapWithOtherControls(page);
});

test.describe('mobile viewport', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('a cylinder can be chosen by touch alone', async ({ page }) => {
    await openWithClearedStorage(page);
    await startDiveByTouch(page, async (target) => {
      await target.locator('[data-setup-group=mode] [data-setup-option=tec]').tap();
      await target.locator('[data-setup-tank-add]').tap();
    });
    await page.locator('[data-renderer=pixi] canvas').waitFor();
    // The ↓ button is the touch S that begins the dive (#199).
    await page.locator('[data-control="descend"]').tap();
    await expect(page.locator('[data-surface-prompt]')).toBeHidden();

    await page.locator('[data-tank="1"]').tap();

    await expect(page.locator('[data-tank="1"]')).toHaveAttribute('aria-pressed', 'true');
    const saved = await savedStateWhere(page, (state) => state.activeTankIndex === 1);
    expect(saved.state.activeTankIndex).toBe(1);
  });

  test('no cylinder button overlaps another control', async ({ page }) => {
    // The gap check below measures the cylinder row against itself, which is
    // why it stayed green while cylinders 4-6 sat underneath the D-pad at
    // 390px — five overlapping pairs, both at z-index 4, with the D-pad
    // painting over them because it comes later in the DOM (#163 review).
    // A control you cannot press is worse than one that is slightly small.
    await startSixCylinderDive(page);
    await expectNoOverlapWithOtherControls(page);
  });

  test('every cylinder button meets the 44px touch target with 8px spacing', async ({ page }) => {
    // The #121 rule, applied to the controls this slice adds.
    await startSixCylinderDive(page);

    const boxes = [];
    for (const handle of await page.locator('[data-wreck-tanks] button').all()) {
      const box = await handle.boundingBox();
      if (box) boxes.push(box);
    }
    expect(boxes).toHaveLength(6);

    for (const box of boxes) {
      expect(Math.round(box.width), 'button width').toBeGreaterThanOrEqual(44);
      expect(Math.round(box.height), 'button height').toBeGreaterThanOrEqual(44);
    }
    // Pairwise, not just along one row: the row wraps at this width, so
    // comparing each button with the previous one in document order would
    // measure a negative "gap" at every line break and prove nothing about
    // the buttons that sit above each other.
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        const gapX = Math.max(a.x - (b.x + b.width), b.x - (a.x + a.width));
        const gapY = Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height));
        expect(
          Math.round(Math.max(gapX, gapY)),
          `spacing between cylinders ${i + 1} and ${j + 1}`,
        ).toBeGreaterThanOrEqual(8);
      }
    }
  });
});

// The dock against the D-pad on the narrowest phones (#328). The checks
// above ask only for no overlap, at 390x844; at 340x640 the six-cylinder
// row reached 8px into "Fin left", and on a rebreather at 412x915 the
// bailout stood 1.4px from it (#255). Every dock button, for every cylinder
// count and on a rebreather, at least 8px from every button of the pad, at
// the six portrait sizes of rule 1 and at 412x915.
test.describe('the dock against the D-pad', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  const SIZES = [[320, 568], [340, 640], [360, 640], [375, 553], [375, 667], [390, 844], [412, 915]];

  /** The least distance from any dock button to any pad button, and the pair. */
  const nearestDockToPad = (page) =>
    page.evaluate(() => {
      const boxes = (selector) =>
        [...document.querySelectorAll(selector)]
          .filter((element) => element.getClientRects().length > 0)
          .map((element) => ({
            label: element.getAttribute('aria-label') ?? element.textContent,
            rect: element.getBoundingClientRect(),
          }));
      const dock = boxes('.wreck-dock button');
      const pad = boxes('.wreck-controls button');
      let nearest = { apart: Infinity, pair: '' };
      for (const a of dock) {
        for (const b of pad) {
          const apart = Math.max(
            a.rect.left - b.rect.right,
            b.rect.left - a.rect.right,
            a.rect.top - b.rect.bottom,
            b.rect.top - a.rect.bottom,
          );
          if (apart < nearest.apart) nearest = { apart: Math.round(apart * 10) / 10, pair: `${a.label} <-> ${b.label}` };
        }
      }
      const rows = new Set(dock.map((button) => Math.round(button.rect.top))).size;
      return { ...nearest, dock: dock.length, pad: pad.length, rows };
    });

  const CASES = [['tec', 2], ['tec', 3], ['tec', 4], ['tec', 5], ['tec', 6], ['ccr', 0]];
  for (const [mode, cylinders] of CASES) {
    const name = mode === 'ccr' ? 'a rebreather' : `${cylinders} cylinders`;
    test(`with ${name}, every dock button stands 8px clear of the pad on the narrowest phones`, async ({ page }) => {
      if (mode === 'ccr') {
        await startCcrDive(page);
      } else {
        await openWithClearedStorage(page);
        await acceptSafetyGate(page);
        await page.locator('[data-setup-group=mode] [data-setup-option=tec]').check();
        for (let i = 1; i < cylinders; i += 1) await page.locator('[data-setup-tank-add]').click();
        await page.locator('[data-start-dive]').click();
        await page.locator('[data-renderer=pixi] canvas').waitFor();
        await descendTo(page, 1);
      }
      const dockButtons = mode === 'ccr' ? 3 : cylinders;
      for (const [width, height] of SIZES) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const label = `${name} at ${width}x${height}`;
        const measured = await nearestDockToPad(page);
        // Soft, so a failure reports every size rather than its first.
        expect.soft(measured.dock, `${label}: dock buttons shown`).toBe(dockButtons);
        expect.soft(measured.pad, `${label}: pad buttons shown`).toBeGreaterThanOrEqual(5);
        expect.soft(measured.apart, `${label}: ${measured.pair}`).toBeGreaterThanOrEqual(8);
        // The rebreather row keeps its two rows from 340px up, as under the
        // old cap: a third ran the dock into the HUD at 340x640 on the linux
        // runners' fonts (the narrow-phone matrix below).
        if (mode === 'ccr' && width >= 340) expect.soft(measured.rows, `${label}: dock rows`).toBeLessThanOrEqual(2);
      }
    });
  }
});

// The active-cylinder readout (#163, HUD half). Until this row existed the
// tests above had to read the save to learn which cylinder was breathed.
test.describe('cylinder readout', () => {
  test('the HUD names the cylinder being breathed and follows a switch', async ({ page }) => {
    await startTwoCylinderDive(page);
    const cylinder = page.locator('.wreck-hud [data-hud-metric="cylinder"] dd');

    await expect(cylinder).toContainText('1 ·');
    await page.keyboard.press('2');
    await expect(cylinder).toContainText('2 ·');
    // The oxygen fraction is part of the row, so a switch between two
    // different mixes reads as a change of gas and not only of number.
    await expect(cylinder).toContainText('21%');
  });

  test('a closed-circuit dive shows the loop, not a cylinder', async ({ page }) => {
    // tanks[0] exists on a CCR dive only because the codec requires one; it
    // is not being breathed and must not be named as if it were.
    await openWithClearedStorage(page);
    await acceptSafetyGate(page);
    await page.locator('[data-setup-group=mode] [data-setup-option=ccr]').check();
    await expect(page.locator('[data-setup-stepper=setpoint]')).toBeVisible();
    await page.locator('[data-start-dive]').click();
    await page.locator('[data-renderer=pixi] canvas').waitFor();

    await expect(page.locator('.wreck-hud [data-hud-metric="cylinder"] dd')).toHaveText(
      'Rebreather loop',
    );
  });

  test('a bailed-out closed-circuit dive names the diluent cylinder', async ({ page }) => {
    // After a bailout the model breathes the diluent open-circuit
    // (breathingSourceForState), and a save can resume in that state. The
    // row used to say "Rebreather loop" for any CCR dive (#163 review
    // round 1); the loop is exactly what a bailed-out diver is not on.
    await openWithClearedStorage(page);
    await acceptSafetyGate(page);
    await page.locator('[data-setup-group=mode] [data-setup-option=ccr]').check();
    await expect(page.locator('[data-setup-stepper=setpoint]')).toBeVisible();
    await page.locator('[data-start-dive]').click();
    await page.locator('[data-renderer=pixi] canvas').waitFor();
    await beginDescent(page);

    const saved = await persistedSave(page);
    saved.state.ccr.onBailout = true;
    saved.state.events.push({ type: 'bailout', elapsedTimeS: saved.state.elapsedTimeS });

    await page.goto('/dist/');
    await page.evaluate(
      ([key, value]) => window.localStorage.setItem(key, value),
      [SAVE_KEY, JSON.stringify(saved)],
    );
    // Read as the page opens, on the setup screen without the gate,
    // accepted earlier in this context (#305).
    await page.reload();
    await expectSetupWithoutGate(page);
    await page.locator('[data-resume-continue]').click();
    await page.locator('[data-renderer=pixi] canvas').waitFor();

    await expect(page.locator('.wreck-hud [data-hud-metric="cylinder"] dd')).toHaveText(
      'Bailout · diluent cylinder',
    );
  });
});

// The torch has had a key and a button since the wreck slice; what #163's
// definition of done adds is that the two must reach the same state, which
// nothing asserted for the keyboard path.
test('the torch key and the torch button reach the same state', async ({ page }) => {
  await openWithClearedStorage(page);
  await startDiveByKeyboard(page);
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  // The torch works only while diving (#223 Codex round 1).
  await beginDescent(page);
  const torch = page.locator('[data-torch]');
  await expect(torch).toHaveAttribute('aria-pressed', 'true');

  await page.keyboard.press('t');
  await expect(torch).toHaveAttribute('aria-pressed', 'false');

  await torch.click();
  await expect(torch).toHaveAttribute('aria-pressed', 'true');
});

/**
 * The stops the fast-forward tests resume a dive at. The numbers are pinned
 * in tests/unit/game-controller-fast-forward.test.ts, so this fixture and the
 * unit tests cannot drift apart silently.
 *
 * - `midWater`: every compartment at 3.0 bar of nitrogen puts the ceiling at
 *   17.5 m under the default gradient factors, and decoStop() rounds that up
 *   to 18 m. The diver is parked there neutral and at rest: since #199 the
 *   route is open to the surface, so nothing but buoyancy holds it there.
 * - `onTheFloor`: 5.0 bar puts the stop at 39 m, and the diver lies on the
 *   vehicle deck's floor at x 50, its body on the slab at 39 m (#240), with
 *   the 2 L a dive leaves the surface with. The deck holds it within
 *   legacy's 1.5 m of the stop while a vertical key is held.
 */
const DECO_STOPS = Object.freeze({
  midWater: Object.freeze({ depthM: 18, nitrogenBar: 3, bcdGasSurfaceLiters: 9.990465669399928 }),
  onTheFloor: Object.freeze({ positionM: 50, depthM: 38.7, nitrogenBar: 5, bcdGasSurfaceLiters: 2 }),
});

/**
 * A dive resumed while holding a decompression stop.
 *
 * Built by starting a real dive and editing its save, as the empty-cylinder
 * test does, so the payload has whatever shape the codec currently requires.
 */
async function startDiveAtDecoStop(page, configure, stop = DECO_STOPS.midWater) {
  await openWithClearedStorage(page);
  await acceptSafetyGate(page);
  if (configure) await configure(page);
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await beginDescent(page);

  const saved = await persistedSave(page);
  saved.state.depthM = stop.depthM;
  saved.state.maxDepthM = Math.max(34, stop.depthM);
  if (stop.positionM !== undefined) saved.session.routePositionM = stop.positionM;
  saved.state.verticalVelocityMpm = 0;
  saved.state.bcdGasSurfaceLiters = stop.bcdGasSurfaceLiters;
  saved.state.tissues.nitrogenBar = saved.state.tissues.nitrogenBar.map(() => stop.nitrogenBar);

  await page.goto('/dist/');
  await page.evaluate(
    ([key, value]) => window.localStorage.setItem(key, value),
    [SAVE_KEY, JSON.stringify(saved)],
  );
  // Read as the page opens, on the setup screen without the gate,
  // accepted earlier in this context (#305).
  await page.reload();
  await expectSetupWithoutGate(page);
  await page.locator('[data-resume-continue]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  // Offered from the first frame: the ceiling is computed from the model's
  // own tissues, not awaited from the forecast worker.
  await expect(page.locator('[data-fast-forward]')).toBeVisible();
}

const fastForwardButton = (page) => page.locator('[data-fast-forward]');
const fastForwardIndicator = (page) => page.locator('[data-fast-forward-indicator]');

// Fast-forward (#163): F and a button, offered only while a stop is held,
// mirroring src/game-loop.js updateDiving() and src/touch.js touchUpdateUI().
test.describe('fast-forward', () => {
  test('is not offered on a dive with no stop to wait out', async ({ page }) => {
    // A fresh dive at the surface on air has no ceiling and no safety stop
    // under way, so legacy's canFastForward is false: the button is not
    // shown and F is left to whoever else wants
    // it rather than claimed and discarded (the #163 review's rule for the
    // digit keys, applied here too).
    await openWithClearedStorage(page);
    await startDiveByKeyboard(page);
    await page.locator('[data-renderer=pixi] canvas').waitFor();

    await expect(fastForwardButton(page)).toBeHidden();
    await expect(fastForwardIndicator(page)).toBeHidden();

    await page.evaluate(() => {
      window.__fastForwardKeyClaimed = null;
      window.addEventListener('keydown', (event) => {
        if (event.key === 'f') window.__fastForwardKeyClaimed = event.defaultPrevented;
      });
    });
    await page.keyboard.press('f');
    expect(await page.evaluate(() => window.__fastForwardKeyClaimed)).toBe(false);
    await expect(fastForwardIndicator(page)).toBeHidden();
  });

  test('F runs the dive clock ten times faster while the stop is held', async ({ page }) => {
    // Ten times the normal clock, which is itself three times real time
    // (#195): legacy's TIME_ACCELERATION * FAST_FORWARD_MULTIPLIER.
    await startDiveAtDecoStop(page);
    await expect(fastForwardButton(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(fastForwardIndicator(page)).toBeHidden();

    await page.keyboard.press('f');

    await expect(fastForwardButton(page)).toHaveAttribute('aria-pressed', 'true');
    // Said in words, not only through the button's state: the diver has to
    // be told the clock is running fast (docs/decisions.md, colour alone).
    await expect(fastForwardIndicator(page)).toBeVisible();
    // As read, the badge's aria-hidden short form left out (#259): the
    // paragraph's text holds both forms, one of them for the eye only.
    await expect(fastForwardIndicator(page)).toMatchAriaSnapshot('- paragraph: Fast-forward ×10');

    // The rate, as the clock-rate test above measures it: dive seconds
    // between two saves against the real time between them, each frame
    // counted at most 0.1 s as legacy caps it. Neither the save cadence nor
    // dropped frames move it, so it pins the multiplier itself: ten times
    // three is 30, where a reading from one save against a deadline could
    // not tell 30 from 9 (#210 Codex round 1).
    //
    // The saves are counted in the same page measurement, against the page's
    // monotonic clock: legacy autosaves every 3 real seconds
    // (SAVE_INTERVAL_MS), not every few dive seconds, which at 30x would
    // write the whole save several times a second (#204 pre-review).
    const measured = await page.evaluate(
      (key) =>
        new Promise((resolve) => {
          const startMs = performance.now();
          let writes = 0;
          const setItem = window.localStorage.setItem.bind(window.localStorage);
          window.localStorage.setItem = (name, value) => {
            if (name === key) writes += 1;
            setItem(name, value);
          };
          let last = null;
          let first = null;
          let previousMs = null;
          let countedRealS = 0;
          const poll = (nowMs) => {
            if (previousMs !== null && first !== null) {
              countedRealS += Math.min(0.1, (nowMs - previousMs) / 1000);
            }
            previousMs = nowMs;
            const raw = window.localStorage.getItem(key);
            const elapsedS = raw === null ? null : JSON.parse(raw).state.elapsedTimeS;
            if (elapsedS !== null && elapsedS !== last) {
              if (last !== null && first === null) {
                first = { elapsedS };
              } else if (first !== null && elapsedS >= first.elapsedS + 60) {
                resolve({
                  rate: (elapsedS - first.elapsedS) / countedRealS,
                  writes,
                  realMs: performance.now() - startMs,
                });
                return;
              }
              last = elapsedS;
            }
            requestAnimationFrame(poll);
          };
          requestAnimationFrame(poll);
        }),
      SAVE_KEY,
    );
    expect(measured.rate).toBeGreaterThan(27);
    expect(measured.rate).toBeLessThan(33);
    // One autosave per 3 real seconds, whatever the dive clock does: at most
    // one more than the intervals that passed. Counting dive time, the
    // sixty and more dive seconds measured would have been a dozen.
    expect(measured.writes).toBeLessThanOrEqual(Math.floor(measured.realMs / 3000) + 1);

    // And off again on the next press.
    await page.keyboard.press('f');
    await expect(fastForwardButton(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(fastForwardIndicator(page)).toBeHidden();
  });

  test('the button reaches the same state as the key', async ({ page }) => {
    await startDiveAtDecoStop(page);

    await fastForwardButton(page).click();
    await expect(fastForwardButton(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(fastForwardIndicator(page)).toBeVisible();

    // Mixed: on by button, off by key. One control, two ways in.
    await page.keyboard.press('f');
    await expect(fastForwardButton(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(fastForwardIndicator(page)).toBeHidden();
  });

  test('holding a vertical key ends it, and releasing does not resume it', async ({ page }) => {
    // src/game-loop.js: `canFastForward && !keys['w'] && !keys['arrowup']
    // && !keys['s'] && !keys['arrowdown']`, else fastForwardActive = false.
    await startDiveAtDecoStop(page, undefined, DECO_STOPS.onTheFloor);
    await page.keyboard.press('f');
    await expect(fastForwardIndicator(page)).toBeVisible();

    await page.keyboard.down('ArrowDown');
    // Not on offer while the key is held, and off.
    await expect(fastForwardButton(page)).toBeHidden();
    await expect(fastForwardIndicator(page)).toBeHidden();

    await page.keyboard.up('ArrowDown');
    // The diver lies on the vehicle deck, so venting leaves it at the stop
    // and the control returns — unpressed. Legacy cleared the flag; only a
    // new press sets it again.
    await expect(fastForwardButton(page)).toBeVisible();
    await expect(fastForwardButton(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(fastForwardIndicator(page)).toBeHidden();
  });

  test('a cylinder switch ends it', async ({ page }) => {
    // src/game-loop.js TASK-019 clears fastForwardActive with the switch.
    await startDiveAtDecoStop(page, configureTwoCylinderTec);
    await expect(page.locator('[data-wreck-tanks] button')).toHaveCount(2);
    await page.keyboard.press('f');
    await expect(fastForwardIndicator(page)).toBeVisible();

    await page.keyboard.press('2');

    await expect(page.locator('[data-tank="1"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(fastForwardIndicator(page)).toBeHidden();
    await expect(fastForwardButton(page)).toHaveAttribute('aria-pressed', 'false');
    // Still at the stop, so still on offer for a new decision.
    await expect(fastForwardButton(page)).toBeVisible();
  });

  test.describe('mobile viewport', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('can be toggled by touch and meets the 44px target', async ({ page }) => {
      await startDiveAtDecoStop(page);

      const box = await fastForwardButton(page).boundingBox();
      expect(box).not.toBeNull();
      expect(Math.round(box.width), 'button width').toBeGreaterThanOrEqual(44);
      expect(Math.round(box.height), 'button height').toBeGreaterThanOrEqual(44);

      await fastForwardButton(page).tap();
      await expect(fastForwardButton(page)).toHaveAttribute('aria-pressed', 'true');
      await expect(fastForwardIndicator(page)).toBeVisible();
    });
  });
});

// The rebreather controls (#163): [ and ] move the setpoint, B bails out,
// mirroring src/game-loop.js updateDiving and src/touch.js
// updateCcrDiveButtonVisibility; and the loop's HUD rows and warnings, from
// the CCR gas box and warning banner in src/renderer.js.

/**
 * A CCR dive, under way below the surface unless `descend` is false: the
 * descent draws diluent into the loop, as legacy's updateCCRDiluent, so a
 * spec that reads the cylinders as configured stays at the surface.
 */
async function startCcrDive(page, { descend = true } = {}) {
  await openWithClearedStorage(page);
  await acceptSafetyGate(page);
  await page.locator('[data-setup-group=mode] [data-setup-option=ccr]').check();
  await expect(page.locator('[data-setup-stepper=setpoint]')).toBeVisible();
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  // The loop's buttons wait at the surface, as legacy shows them only in
  // 'diving' (#223 pre-review).
  await expect(page.locator('[data-wreck-ccr]')).toBeHidden();
  if (descend) {
    await descendTo(page, 1);
    await expect(page.locator('[data-wreck-ccr]')).toBeVisible();
  }
}

/** Starts a CCR dive, edits its save with `mutate`, and resumes it. */
async function resumeCcrDiveWith(page, mutate) {
  await startCcrDive(page);
  const saved = await persistedSave(page);
  mutate(saved.state);
  await page.goto('/dist/');
  await page.evaluate(
    ([key, value]) => window.localStorage.setItem(key, value),
    [SAVE_KEY, JSON.stringify(saved)],
  );
  // Read as the page opens, on the setup screen without the gate,
  // accepted earlier in this context (#305).
  await page.reload();
  await expectSetupWithoutGate(page);
  await page.locator('[data-resume-continue]').click();
  // A failed state ends on the game-over screen (#159) instead of the canvas.
  await page.locator('[data-renderer=pixi] canvas, [data-game-over]').first().waitFor();
}

/**
 * The save once it satisfies `predicate`, or the latest one after
 * `timeoutMs` so the caller's own expect reports the mismatch.
 *
 * persistedSave() waits only for a save to exist. The app writes one every
 * 3 real seconds (#204), so a read right after a key press, a click or a
 * tap can return the save made before it — a real ordering in the app, not
 * a bug in it, and one the HUD assertion just before does not cover because
 * the HUD is fed by the frame, not the save (#207).
 */
async function savedStateWhere(page, predicate, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const saved = await persistedSave(page);
    if (predicate(saved.state) || Date.now() > deadline) return saved;
    await page.waitForTimeout(250);
  }
}

/**
 * The HUD panel and every visible HUD row against every visible control and
 * the hint. The panel itself is included, not only its rows: at 844x390 the
 * rows stopped short of the dock while the panel's padding and background ran
 * 9px into it, and a control drawn over the panel's edge is still a control
 * drawn over the HUD.
 */
async function expectHudClearOfControls(page) {
  const boxesOf = (selector) =>
    page.evaluate((sel) => {
      return [...document.querySelectorAll(sel)]
        .filter((el) => el.getClientRects().length > 0)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            label: el.dataset.hudMetric || el.getAttribute('aria-label') || el.className,
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
          };
        });
    }, selector);
  // The gas-information panel counts as HUD too when it is open (#163): it
  // shares the HUD's column and must stop above the controls just the same.
  const rows = await boxesOf('.wreck-hud, .wreck-hud > div, .gas-info');
  const controls = await boxesOf(
    '.wreck-controls button, .wreck-dock button, .controls-hint',
  );
  expect(rows.length).toBeGreaterThan(0);
  expect(controls.length).toBeGreaterThan(0);
  for (const row of rows) {
    for (const control of controls) {
      const dx = Math.min(row.x + row.width, control.x + control.width) - Math.max(row.x, control.x);
      const dy = Math.min(row.y + row.height, control.y + control.height) - Math.max(row.y, control.y);
      expect(
        dx <= 0 || dy <= 0,
        `HUD row ${row.label} meets ${control.label} by ${Math.round(dx)}x${Math.round(dy)}px`,
      ).toBe(true);
    }
  }
}

const hudRow = (page, name) => page.locator(`.wreck-hud [data-hud-metric="${name}"]`);
const hudValue = (page, name) => hudRow(page, name).locator('dd');
const LOOP_ROWS = ['setpoint', 'loopPo2', 'oxygenCylinder', 'diluentCylinder', 'scrubber'];

/** Whether the controller claimed `key` on the next press, read via defaultPrevented. */
async function pressAndReadClaim(page, key) {
  await page.evaluate((k) => {
    window.__keyClaimed = null;
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key === k) window.__keyClaimed = event.defaultPrevented;
      },
      { once: true },
    );
  }, key);
  await page.keyboard.press(key);
  return page.evaluate(() => window.__keyClaimed);
}

test.describe('rebreather controls', () => {
  test('the loop rows replace the gas row on a closed-circuit dive', async ({ page }) => {
    // src/renderer.js draws SP, PO2, O2, DIL and SCR where the open-circuit
    // gas box would be. The gas row here would otherwise show tanks[0], the
    // codec's placeholder cylinder, at a pressure nobody draws down.
    await startCcrDive(page, { descend: false });

    for (const name of LOOP_ROWS) {
      await expect(hudRow(page, name), `${name} row`).toBeVisible();
    }
    await expect(hudRow(page, 'gas')).toBeHidden();
    await expect(hudValue(page, 'setpoint')).toHaveText('0.70 bar');
    await expect(hudValue(page, 'loopPo2')).not.toHaveText('—');
    await expect(hudValue(page, 'oxygenCylinder')).toHaveText('200 bar');
    await expect(hudValue(page, 'diluentCylinder')).toHaveText('200 bar');
    await expect(hudValue(page, 'scrubber')).not.toHaveText('—');
  });

  test('open circuit shows neither the rows nor the controls, and leaves the keys alone', async ({ page }) => {
    await openWithClearedStorage(page);
    await startDiveByKeyboard(page);
    await page.locator('[data-renderer=pixi] canvas').waitFor();
    await beginDescent(page);

    for (const name of LOOP_ROWS) {
      await expect(hudRow(page, name), `${name} row`).toBeHidden();
    }
    await expect(hudRow(page, 'gas')).toBeVisible();
    await expect(page.locator('[data-wreck-ccr]')).toBeHidden();

    // Legacy gates the keys on `diveMode === 'ccr'`; here they are left to
    // whoever else wants them rather than claimed and discarded.
    expect(await pressAndReadClaim(page, ']')).toBe(false);
    expect(await pressAndReadClaim(page, 'b')).toBe(false);
    const saved = await persistedSave(page);
    expect(saved.state.ccr).toBeNull();
  });

  test('] raises the setpoint by a tenth and [ lowers it', async ({ page }) => {
    await startCcrDive(page);

    await page.keyboard.press(']');
    await expect(hudValue(page, 'setpoint')).toHaveText('0.80 bar');
    let saved = await savedStateWhere(page, (s) => s.ccr.targetPo2Bar === 0.8);
    expect(saved.state.ccr.targetPo2Bar).toBe(0.8);

    await page.keyboard.press('[');
    await expect(hudValue(page, 'setpoint')).toHaveText('0.70 bar');
    saved = await savedStateWhere(page, (s) => s.ccr.targetPo2Bar === 0.7);
    expect(saved.state.ccr.targetPo2Bar).toBe(0.7);
  });

  test('holding ] keeps raising the setpoint, as legacy does', async ({ page }) => {
    // Legacy's keydown listener sets keys[']'] on every event, autorepeat
    // included, and updateDiving consumes one step per set (#163 review
    // round 3 on PR #182). Playwright marks every keyboard.down() after the
    // first as a repeat until the key is released, which is what a held key
    // sends. Each repeat is awaited on the HUD before the next: legacy takes
    // one step per frame that finds the key set, so repeats landing in one
    // frame are one step there too, and Firefox delivers all three inside a
    // frame where Chromium's protocol round trips happened to spread them
    // (#302).
    await startCcrDive(page);

    await page.keyboard.down(']');
    await expect(hudValue(page, 'setpoint')).toHaveText('0.80 bar');
    await page.keyboard.down(']');
    await expect(hudValue(page, 'setpoint')).toHaveText('0.90 bar');
    await page.keyboard.down(']');
    await page.keyboard.up(']');

    await expect(hudValue(page, 'setpoint')).toHaveText('1.00 bar');
    const saved = await savedStateWhere(page, (s) => s.ccr.targetPo2Bar === 1);
    expect(saved.state.ccr.targetPo2Bar).toBe(1);
  });

  test('the setpoint buttons reach the same state as the keys', async ({ page }) => {
    await startCcrDive(page);

    await page.locator('[data-setpoint="increase"]').click();
    await expect(hudValue(page, 'setpoint')).toHaveText('0.80 bar');
    // Mixed: up by button, down by key. One control, two ways in.
    await page.keyboard.press('[');
    await expect(hudValue(page, 'setpoint')).toHaveText('0.70 bar');
    await page.locator('[data-setpoint="decrease"]').click();
    await expect(hudValue(page, 'setpoint')).toHaveText('0.60 bar');

    const saved = await savedStateWhere(page, (s) => s.ccr.targetPo2Bar === 0.6);
    expect(saved.state.ccr.targetPo2Bar).toBe(0.6);
  });

  test('B bails out to open circuit, and nothing can undo it', async ({ page }) => {
    // src/game-loop.js TASK-032F. Confirmed by state, not by a dialog (#67):
    // the row that held the button is gone, the cylinder row names the
    // diluent, and the model refuses a second bailout and any setpoint move.
    await startCcrDive(page);

    await page.keyboard.press('b');

    await expect(hudValue(page, 'cylinder')).toHaveText('Bailout · diluent cylinder');
    await expect(page.locator('[data-wreck-ccr]')).toBeHidden();
    let saved = await savedStateWhere(page, (s) => s.ccr.onBailout);
    expect(saved.state.ccr.onBailout).toBe(true);
    expect(saved.state.events.filter((e) => e.type === 'bailout')).toHaveLength(1);

    // The keys are no longer claimed, and change nothing. Waiting for a
    // save newer than the one above, so the assertion reads state written
    // after the presses rather than the save that preceded them.
    expect(await pressAndReadClaim(page, 'b')).toBe(false);
    expect(await pressAndReadClaim(page, ']')).toBe(false);
    const savedAtS = saved.state.elapsedTimeS;
    saved = await savedStateWhere(page, (s) => s.elapsedTimeS > savedAtS);
    expect(saved.state.elapsedTimeS).toBeGreaterThan(savedAtS);
    expect(saved.state.ccr.onBailout).toBe(true);
    expect(saved.state.ccr.targetPo2Bar).toBe(0.7);
    expect(saved.state.events.filter((e) => e.type === 'bailout')).toHaveLength(1);
  });

  test('the bailout button reaches the same state as the key', async ({ page }) => {
    await startCcrDive(page);

    await page.locator('[data-bailout]').click();

    await expect(hudValue(page, 'cylinder')).toHaveText('Bailout · diluent cylinder');
    await expect(page.locator('[data-wreck-ccr]')).toBeHidden();
    const saved = await savedStateWhere(page, (s) => s.ccr.onBailout);
    expect(saved.state.ccr.onBailout).toBe(true);
    expect(saved.state.events.filter((e) => e.type === 'bailout')).toHaveLength(1);
  });

  test('a nearly spent scrubber warns, in words', async ({ page }) => {
    // src/renderer.js TASK-032E: SCR LOW under ten minutes.
    await resumeCcrDiveWith(page, (state) => {
      state.ccr.scrubberRemainingS = 5 * 60;
      // A save cannot show the scrubber used for longer than the dive has run
      // (#211), so this loop is one that started with this much left.
      state.ccr.scrubberTotalS = state.ccr.scrubberRemainingS;
    });

    await expect(page.locator('[role="alert"]')).toHaveText('Scrubber nearly spent — end the dive');
    await expect(page.locator('.status-chip')).toContainText('Scrubber low');
  });

  test('a failed scrubber warns of CO₂ buildup', async ({ page }) => {
    // src/renderer.js TASK-032E: CO2! once scrubberFailed.
    await resumeCcrDiveWith(page, (state) => {
      state.ccr.scrubberRemainingS = 0;
      // A save cannot show the scrubber used for longer than the dive has run
      // (#211), so this loop is one that started with this much left.
      state.ccr.scrubberTotalS = 0;
      state.ccr.scrubberFailed = true;
    });

    await expect(page.locator('[role="alert"]')).toHaveText(
      'Scrubber failed — simulated CO₂ buildup, bail out',
    );
    await expect(page.locator('.status-chip')).toContainText('CO₂ buildup');
  });

  test('a rebreather cylinder under 30 bar is marked and warns', async ({ page }) => {
    // src/renderer.js marks the O2 and DIL rows in danger tone with the ⚠
    // prefix under 30 bar (#163 review round 2 on PR #182). Here that is the
    // glyph in the row and the low-gas warning in words.
    await resumeCcrDiveWith(page, (state) => {
      state.ccr.oxygenCylinderPressureBar = 25;
    });

    await expect(hudValue(page, 'oxygenCylinder')).toHaveText('⚠ 25 bar');
    await expect(hudRow(page, 'oxygenCylinder')).toHaveAttribute('data-danger', '');
    await expect(hudValue(page, 'diluentCylinder')).toHaveText('200 bar');
    await expect(page.locator('[role="alert"]')).toHaveText(
      'Low gas pressure — begin a controlled exit',
    );
    await expect(page.locator('.status-chip')).toContainText('Low gas');
  });

  test('the cylinder rows show whole bar, so the reading and the mark agree at 30', async ({ page }) => {
    // #163 review round 4 on PR #182. The rule reads the rounded pressure, as
    // legacy's does; the row used to show one decimal, so 29.6 bar appeared
    // under the threshold with no mark. Legacy rounds the display too.
    await resumeCcrDiveWith(page, (state) => {
      state.ccr.oxygenCylinderPressureBar = 29.6;
      state.ccr.diluentCylinderPressureBar = 29.4;
    });

    await expect(hudValue(page, 'oxygenCylinder')).toHaveText('30 bar');
    await expect(hudRow(page, 'oxygenCylinder')).not.toHaveAttribute('data-danger', '');
    await expect(hudValue(page, 'diluentCylinder')).toHaveText('⚠ 29 bar');
    await expect(hudRow(page, 'diluentCylinder')).toHaveAttribute('data-danger', '');
  });

  test('the scrubber reads in whole minutes, as legacy draws it', async ({ page }) => {
    await resumeCcrDiveWith(page, (state) => {
      state.ccr.scrubberRemainingS = 150 * 60 + 20;
      // A save cannot show the scrubber used for longer than the dive has run
      // (#211), so this loop is one that started with this much left.
      state.ccr.scrubberTotalS = state.ccr.scrubberRemainingS;
    });
    await expect(hudValue(page, 'scrubber')).toHaveText(/^150 min$/);
  });

  test('a failed rebreather dive ends on the game-over screen', async ({ page }) => {
    await resumeCcrDiveWith(page, (state) => {
      state.failure.reason = 'ccr-hypoxia';
      state.events.push({
        type: 'failure',
        elapsedTimeS: state.elapsedTimeS,
        failureReason: 'ccr-hypoxia',
      });
    });

    // A failed dive ends on the game-over screen (#159), so the controls this
    // test used to look for no longer exist to be hidden. What it checks now
    // is that this mode's failure lands there and clears its save.
    await expect(page.locator('[data-game-over]')).toBeVisible();
    await expect(page.locator('[data-game-over-reason]')).toHaveText('Hypoxia — O₂ too low');
    expect(await page.evaluate((key) => window.localStorage.getItem(key), SAVE_KEY)).toBeNull();
  });

  // The HUD against every control, at the sizes a phone takes. The CCR HUD
  // has ten rows; in one column they ran into the dock at short heights
  // (#163 review round 2 on PR #182). Checked for both modes, since the
  // open-circuit HUD shares the layout.
  for (const [width, height] of [[844, 390], [667, 375], [390, 844], [1280, 720]]) {
    test.describe(`${width}x${height}`, () => {
      test.use({ viewport: { width, height } });

      test('no HUD row meets a control on a rebreather dive', async ({ page }) => {
        await startCcrDive(page);
        await expectHudClearOfControls(page);
      });

      test('no HUD row meets a control on a six-cylinder dive', async ({ page }) => {
        await startSixCylinderDive(page);
        await expectHudClearOfControls(page);
      });
    });
  }

  test.describe('mobile viewport', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('the rebreather buttons meet the 44px target with 8px spacing and overlap nothing', async ({ page }) => {
      await startCcrDive(page);

      const boxes = [];
      for (const handle of await page.locator('[data-wreck-ccr] button').all()) {
        const box = await handle.boundingBox();
        if (box) boxes.push(box);
      }
      expect(boxes).toHaveLength(3);
      for (const box of boxes) {
        expect(Math.round(box.width), 'button width').toBeGreaterThanOrEqual(44);
        expect(Math.round(box.height), 'button height').toBeGreaterThanOrEqual(44);
      }
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          const a = boxes[i];
          const b = boxes[j];
          const gapX = Math.max(a.x - (b.x + b.width), b.x - (a.x + a.width));
          const gapY = Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height));
          expect(Math.round(Math.max(gapX, gapY)), `spacing ${i}-${j}`).toBeGreaterThanOrEqual(8);
        }
      }
      await expectNoOverlapWithOtherControls(page, '[data-wreck-ccr] button');
    });

    test('the setpoint and the bailout can be driven by touch alone', async ({ page }) => {
      await startCcrDive(page);

      await page.locator('[data-setpoint="increase"]').tap();
      await expect(hudValue(page, 'setpoint')).toHaveText('0.80 bar');

      await page.locator('[data-bailout]').tap();
      await expect(hudValue(page, 'cylinder')).toHaveText('Bailout · diluent cylinder');
      const saved = await savedStateWhere(page, (s) => s.ccr.onBailout);
      expect(saved.state.ccr.targetPo2Bar).toBe(0.8);
      expect(saved.state.ccr.onBailout).toBe(true);
    });
  });
});

// Gas information (#163): I walks legacy's info pages and Escape closes
// them, mirroring src/state.js (WP-037 / BUG-CCR-3) and the pages
// src/renderer.js draws for infoPageMode 1-5.

const gasInfoPanel = (page) => page.locator('[data-gas-info]');
const gasInfoToggle = (page) => page.locator('[data-gas-info-toggle]');
const gasInfoHeading = (page) => gasInfoPanel(page).locator('h2');

async function startFourCylinderDive(page) {
  await openWithClearedStorage(page);
  await acceptSafetyGate(page);
  await page.locator('[data-setup-group=mode] [data-setup-option=tec]').check();
  for (let i = 0; i < 3; i += 1) {
    await page.locator('[data-setup-tank-add]').click();
  }
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await descendTo(page, 1);
  await expect(page.locator('[data-wreck-tanks] button')).toHaveCount(4);
}

test.describe('gas information', () => {
  test('a recreational dive has none, and leaves I alone', async ({ page }) => {
    // Legacy: `isAdvanced() || diveMode === 'ccr'`.
    await openWithClearedStorage(page);
    await startDiveByKeyboard(page);
    await page.locator('[data-renderer=pixi] canvas').waitFor();

    await expect(gasInfoToggle(page)).toBeHidden();
    expect(await pressAndReadClaim(page, 'i')).toBe(false);
    await expect(gasInfoPanel(page)).toBeHidden();
  });

  test('I walks cylinders, tissues and decompression, then closes', async ({ page }) => {
    await startTwoCylinderDive(page);
    await expect(gasInfoToggle(page)).toBeVisible();
    await expect(gasInfoToggle(page)).toHaveAttribute('aria-expanded', 'false');

    await page.keyboard.press('i');
    await expect(gasInfoPanel(page)).toBeVisible();
    await expect(gasInfoToggle(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(gasInfoHeading(page)).toHaveText('Gas information · Cylinders 1–2');
    await expect(gasInfoPanel(page)).toContainText('Cylinder 1 · Breathing');
    await expect(gasInfoPanel(page)).toContainText('Cylinder 2');
    // Air: floor((1.6 / 0.21 - 1) * 10) = 66 m, legacy's MOD row.
    await expect(gasInfoPanel(page)).toContainText('66 m');
    await expect(gasInfoPanel(page)).toContainText('250 bar');

    await page.keyboard.press('i');
    await expect(gasInfoHeading(page)).toHaveText('Gas information · Tissue saturation');
    await expect(gasInfoPanel(page).locator('.gas-info-bars li')).toHaveCount(16);
    await expect(gasInfoPanel(page).locator('.gas-info-bars li').first()).toContainText(
      /Compartment 1: \d+% of its M-value/,
    );

    await page.keyboard.press('i');
    await expect(gasInfoHeading(page)).toHaveText('Gas information · Decompression');
    // The setup's gradient factors, 35/75 by default.
    await expect(gasInfoPanel(page)).toContainText('GF low');
    await expect(gasInfoPanel(page)).toContainText('35%');
    await expect(gasInfoPanel(page)).toContainText('75%');
    // CNS, which the decompression page waited for (#186). A fresh dive
    // has barely begun, so it reads 0%.
    await expect(gasInfoPanel(page).locator('dl div', { hasText: 'CNS' }).locator('dd')).toHaveText('0%');

    await page.keyboard.press('i');
    await expect(gasInfoPanel(page)).toBeHidden();
    await expect(gasInfoToggle(page)).toHaveAttribute('aria-expanded', 'false');
  });

  test('the default technical dive, one cylinder, has it, and keeps it across a reload', async ({ page }) => {
    // #185 review: counting cylinders read the default technical setup as
    // recreational. The mode now comes from the setup, and from the save on
    // a resume.
    await openWithClearedStorage(page);
    await acceptSafetyGate(page);
    await page.locator('[data-setup-group=mode] [data-setup-option=tec]').check();
    await page.locator('[data-start-dive]').click();
    await page.locator('[data-renderer=pixi] canvas').waitFor();
    // The pages are offered under water, as legacy's gameState 'diving'.
    await descendTo(page, 1);

    await expect(gasInfoToggle(page)).toBeVisible();
    await page.keyboard.press('i');
    await expect(gasInfoHeading(page)).toHaveText('Gas information · Cylinders 1–1');

    const saved = await persistedSave(page);
    // v3 added the mode; every later version keeps it.
    expect(saved.version).toBeGreaterThanOrEqual(3);
    expect(saved.diveMode).toBe('tec');

    // Resume: the setup screen the reload draws says recreational, the save
    // says technical, and the save wins, as it does for the gradient factors.
    // The gate was accepted before the dive, so the load opens on the setup (#305).
    await page.reload();
    await expectSetupWithoutGate(page);
    await page.locator('[data-resume-continue]').click();
    await page.locator('[data-renderer=pixi] canvas').waitFor();
    await expect(gasInfoToggle(page)).toBeVisible();
  });

  test('a CNS exposure past 80% is marked in words, and survives a reload', async ({ page }) => {
    // Legacy: rounded, caution from 50, danger from 80 with the warning
    // glyph. The value comes from the save (v4), so this also shows CNS
    // persists across a resume.
    await startTwoCylinderDive(page);
    const saved = await persistedSave(page);
    // CNS is kept from v4; older saves reset it.
    expect(saved.version).toBeGreaterThanOrEqual(4);
    saved.state.cnsPercent = 84.6;
    await page.goto('/dist/');
    await page.evaluate(
      ([key, value]) => window.localStorage.setItem(key, value),
      [SAVE_KEY, JSON.stringify(saved)],
    );
    // Read as the page opens, on the setup screen without the gate,
    // accepted earlier in this context (#305).
    await page.reload();
    await expectSetupWithoutGate(page);
    await page.locator('[data-resume-continue]').click();
    await page.locator('[data-renderer=pixi] canvas').waitFor();
    // I reads the dive's first frame, which the canvas can come before: the
    // toggle shows once that frame has offered the pages. Without the wait
    // linux CI lost one press and stopped on the tissue page.
    await expect(gasInfoToggle(page)).toBeVisible();

    for (let i = 0; i < 3; i += 1) await page.keyboard.press('i');
    await expect(gasInfoHeading(page)).toHaveText('Gas information · Decompression');
    await expect(gasInfoPanel(page).locator('dl div', { hasText: 'CNS' }).locator('dd')).toHaveText('⚠ 85%');
  });

  test('four cylinders get a second cylinders page', async ({ page }) => {
    // Legacy skips page 2 unless tankCount > 3.
    await startFourCylinderDive(page);
    await page.keyboard.press('i');
    await expect(gasInfoHeading(page)).toHaveText('Gas information · Cylinders 1–3');
    await page.keyboard.press('i');
    await expect(gasInfoHeading(page)).toHaveText('Gas information · Cylinders 4–4');
    await expect(gasInfoPanel(page)).toContainText('Cylinder 4');
    await page.keyboard.press('i');
    await expect(gasInfoHeading(page)).toHaveText('Gas information · Tissue saturation');
  });

  test('the button walks the same pages as the key', async ({ page }) => {
    await startTwoCylinderDive(page);

    await gasInfoToggle(page).click();
    await expect(gasInfoHeading(page)).toHaveText('Gas information · Cylinders 1–2');
    // Mixed: on by button, on to the next page by key.
    await page.keyboard.press('i');
    await expect(gasInfoHeading(page)).toHaveText('Gas information · Tissue saturation');
    await gasInfoToggle(page).click();
    await expect(gasInfoHeading(page)).toHaveText('Gas information · Decompression');
  });

  test('Escape closes it, and is left alone while it is closed', async ({ page }) => {
    await startTwoCylinderDive(page);
    expect(await pressAndReadClaim(page, 'Escape')).toBe(false);

    await page.keyboard.press('i');
    await expect(gasInfoPanel(page)).toBeVisible();
    expect(await pressAndReadClaim(page, 'Escape')).toBe(true);
    await expect(gasInfoPanel(page)).toBeHidden();

    // And I starts again from the first page.
    await page.keyboard.press('i');
    await expect(gasInfoHeading(page)).toHaveText('Gas information · Cylinders 1–2');
  });

  test('a rebreather toggles its one page, which follows a bailout', async ({ page }) => {
    // Legacy: `infoPageMode = (infoPageMode === 5) ? 0 : 5`.
    await startCcrDive(page);
    await page.keyboard.press('i');
    await expect(gasInfoHeading(page)).toHaveText('Gas information · Rebreather');
    await expect(gasInfoPanel(page)).toContainText('Loop');
    await expect(gasInfoPanel(page)).toContainText('21% O₂ · 0% He');
    // Legacy's O2 V and DIL V rows (#185 review): the default 2 L and 3 L.
    await expect(gasInfoPanel(page)).toContainText('O₂ cylinder size');
    await expect(gasInfoPanel(page)).toContainText('2 L');
    await expect(gasInfoPanel(page)).toContainText('Diluent cylinder size');
    await expect(gasInfoPanel(page)).toContainText('3 L');

    await page.keyboard.press('b');
    // BAIL in legacy's danger tone; here the glyph says it.
    await expect(gasInfoPanel(page)).toContainText('⚠ Bailout');

    await page.keyboard.press('i');
    await expect(gasInfoPanel(page)).toBeHidden();
  });

  test('a failed dive has no gas information: it ends on the game-over screen', async ({ page }) => {
    // Legacy's gate is gameState === 'diving', and a failed dive is game over.
    await resumeCcrDiveWith(page, (state) => {
      state.failure.reason = 'ccr-co2';
      state.events.push({
        type: 'failure',
        elapsedTimeS: state.elapsedTimeS,
        failureReason: 'ccr-co2',
      });
    });

    // A failed dive ends on the game-over screen (#159), so the controls this
    // test used to look for no longer exist to be hidden. What it checks now
    // is that this mode's failure lands there and clears its save.
    await expect(page.locator('[data-game-over]')).toBeVisible();
    await expect(page.locator('[data-game-over-reason]')).toHaveText('CO₂ poisoning — scrubber exhausted');
    expect(await page.evaluate((key) => window.localStorage.getItem(key), SAVE_KEY)).toBeNull();
  });

  test('the toggle meets the 44px target', async ({ page }) => {
    await startTwoCylinderDive(page);
    const box = await gasInfoToggle(page).boundingBox();
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
  });

  // The HUD and every open page against every control on the narrowest
  // phones, at the tallest HUD each mode shows (#168: Codex round 1 and the
  // pre-review after it on PR #255). German, at a paused safety stop, whose
  // row wraps to two lines. A dock that wrapped to more rows than before ran
  // into an open page at 360 px and into the HUD itself below 344 px.
  //
  // Every distance is at least 8 px, on any platform's fonts. At 320x568 an
  // open page, and on a rebreather the HUD itself, ran into the dock (#258):
  // there the HUD is one column as wide as the screen, and up to 360 px wide
  // or 600 px tall an open page takes the place of the HUD's gas rows.
  // Measured too: a rebreather at a deco stop, its stop row pinned on two
  // lines (measureLayout), where on linux fonts the open page reached 2.2 px
  // into a control at 360x640 when it wrapped; 375x553, a 375x667 phone
  // in Safari with its toolbars; and both modes in the wreck's hold, where
  // the rule of thirds adds a row that stays with an open page. Depth and
  // NDL, and the thirds in the hold, stay on screen.
  const NARROW_SIZES = [[320, 568], [340, 640], [360, 640], [375, 553], [375, 667], [390, 844]];

  /**
   * A German dive in `mode`, resumed at 9 m, neutral, its safety stop paused;
   * with `stop` 'deco' at DECO_STOPS.midWater, under a ceiling; with 'hold'
   * finned from the bow visor's opening under the main deck, into the
   * overhead, as tests/hud-readouts.spec.js enters it (#240).
   */
  async function resumeGermanAtPausedStop(page, mode, stop = 'safety') {
    await openWithClearedStorage(page);
    await page.locator('[data-accept-safety]').click();
    await page.locator('.setup-screen').waitFor();
    await page.locator(`[data-setup-group=mode] [data-setup-option=${mode}]`).check();
    if (mode === 'tec') {
      for (let i = 0; i < 5; i += 1) await page.locator('[data-setup-tank-add]').click();
    }
    await page.locator('[data-start-dive]').click();
    await page.locator('[data-renderer=pixi] canvas').waitFor();
    await descendTo(page, 1);
    const saved = await persistedSave(page);
    // A started stop is paused exactly outside the 2.4-8.3 m band (the save
    // codec's rule); 9 m is, and neutral there (src/core/buoyancy.ts
    // neutralBcdSurfaceLitres) the diver stays.
    const pressureBar = 1 + 9 / 10;
    if (stop === 'hold') {
      Object.assign(saved.state, {
        depthM: 30,
        maxDepthM: Math.max(saved.state.maxDepthM, 30),
        verticalVelocityMpm: 0,
        bcdGasSurfaceLiters: 5,
      });
      saved.session.routePositionM = 19;
    } else if (stop === 'deco') {
      Object.assign(saved.state, {
        depthM: DECO_STOPS.midWater.depthM,
        maxDepthM: 34,
        verticalVelocityMpm: 0,
        bcdGasSurfaceLiters: DECO_STOPS.midWater.bcdGasSurfaceLiters,
      });
      saved.state.tissues.nitrogenBar = saved.state.tissues.nitrogenBar.map(() => DECO_STOPS.midWater.nitrogenBar);
    } else {
      Object.assign(saved.state, {
        depthM: 9,
        maxDepthM: 20,
        verticalVelocityMpm: 0,
        bcdGasSurfaceLiters: (7 + 2 - 3 - 5 * Math.pow(1 / pressureBar, 0.7)) * pressureBar,
        safetyStop: { needed: true, countdownStarted: true, remainingS: 172, paused: true, complete: false },
      });
    }
    await page.goto('/dist/');
    // No hint: on a short screen held upright one takes the place of a
    // rebreather's cylinder rows while it shows (#258), and the HUD is
    // measured at its tallest.
    await page.evaluate(([key, value]) => {
      window.localStorage.setItem(key, value);
      window.localStorage.setItem('diveSim_hintsDone', '1');
    }, [SAVE_KEY, JSON.stringify(saved)]);
    // Read as the page opens, on the setup screen without the gate,
    // accepted earlier in this context (#305).
    await page.reload();
    await expectSetupWithoutGate(page);
    await page.locator('[data-resume-continue]').click();
    await page.locator('[data-renderer=pixi] canvas').waitFor();
    if (stop === 'hold') {
      await page.keyboard.down('d');
      await expect(hudRow(page, 'thirds')).toBeVisible({ timeout: 45_000 });
      await page.keyboard.up('d');
    } else if (stop === 'deco') {
      // The stop's numbers come with the worker's forecast.
      await expect(hudValue(page, 'safetyStop')).toHaveText(/^\d+ m · \d+ min$/, { timeout: 15_000 });
    } else {
      await expect(hudValue(page, 'safetyStop')).toContainText('paused');
    }
  }

  /**
   * The least distance from the HUD or an open page to any visible control,
   * which of `names` are shown and topmost at their centre inside the
   * screen, and the stop row's value's lines. With `pinned`, the stop's
   * value is broken onto two lines for the measurement, after its "·", and
   * restored after it, in one task so no frame writes it in between: the
   * HUD at its tallest at a deco stop, whose row wraps or not as the stop's
   * numbers tick (#258; on linux fonts it once reached 2.2px into a control
   * at 360x640, in the runs where it wrapped).
   */
  const measureLayout = (page, names, pinned) =>
    page.evaluate(([wanted, pin]) => {
      const value = document.querySelector('.wreck-hud [data-hud-metric="safetyStop"] dd');
      const before = [...value.childNodes];
      if (pin) {
        const text = value.textContent;
        const at = text.indexOf('·') + 1;
        value.replaceChildren(text.slice(0, at), document.createElement('br'), text.slice(at).trim());
      }
      try {
        const shown = (element) => element !== null && element.getClientRects().length > 0;
        const blocks = [document.querySelector('.wreck-hud'), document.querySelector('[data-gas-info]')]
          .filter(shown)
          .map((element) => element.getBoundingClientRect());
        let nearest = Infinity;
        for (const control of document.querySelectorAll('.wreck-shell button')) {
          if (!shown(control)) continue;
          const c = control.getBoundingClientRect();
          for (const b of blocks) {
            nearest = Math.min(nearest, Math.max(c.top - b.bottom, b.top - c.bottom, c.left - b.right, b.left - c.right));
          }
        }
        const readouts = wanted.filter((name) => {
          const row = document.querySelector(`.wreck-hud [data-hud-metric="${name}"]`);
          if (row === null || row.getClientRects().length === 0) return false;
          const r = row.getBoundingClientRect();
          const y = r.top + r.height / 2;
          if (r.top < 0 || r.bottom > window.innerHeight) return false;
          return row.contains(document.elementFromPoint(r.left + r.width / 2, y));
        });
        const range = document.createRange();
        range.selectNodeContents(value);
        const stopLines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
        return { nearest: Math.round(nearest * 10) / 10, readouts, stopLines };
      } finally {
        value.replaceChildren(...before);
      }
    }, [names, pinned]);

  const PLACES = { safety: 'at a paused safety stop', deco: 'at a deco stop', hold: "in the wreck's hold" };
  const CASES = [['rec', 'safety'], ['tec', 'safety'], ['ccr', 'safety'], ['ccr', 'deco'], ['tec', 'hold'], ['ccr', 'hold']];
  for (const [mode, stop] of CASES) {
    test.describe(`${mode} in German ${PLACES[stop]}`, () => {
      test.use({ viewport: { width: 390, height: 844 }, locale: 'de-DE' });

      test('the HUD and every open page stand 8px clear of every control on the narrowest phones', async ({ page }) => {
        test.setTimeout(240_000);
        await resumeGermanAtPausedStop(page, mode, stop);
        const measured = {};
        const readouts = {};
        const stopLines = {};
        const wanted = stop === 'hold' ? ['depth', 'ndl', 'thirds'] : ['depth', 'ndl'];
        const measure = async (label) => {
          const now = await measureLayout(page, wanted, stop === 'deco');
          measured[label] = now.nearest;
          readouts[label] = now.readouts;
          stopLines[label] = now.stopLines;
        };
        for (const [width, height] of NARROW_SIZES) {
          await page.setViewportSize({ width, height });
          await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await measure(`${mode} ${width}x${height} closed`);
          if (await gasInfoToggle(page).isVisible()) {
            for (let step = 1; ; step += 1) {
              // By its key: in the hold the diver sinks into narcosis, and
              // the warning banner, centred over the topbar, takes the
              // toggle's clicks at these widths. Each press shows the next
              // page, or closes the last.
              const shown = () =>
                gasInfoPanel(page).evaluate((panel) => (panel.hidden ? '' : panel.querySelector('h2').textContent));
              const before = await shown();
              await page.keyboard.press('i');
              await expect.poll(shown).not.toBe(before);
              if (!(await gasInfoPanel(page).isVisible())) break;
              await measure(`${mode} ${width}x${height} page ${step}`);
            }
          }
        }
        for (const [label, apart] of Object.entries(measured)) {
          // Soft, so a failure reports the whole matrix rather than its first case.
          expect.soft(apart, label).toBeGreaterThanOrEqual(8);
          expect.soft(readouts[label], label).toEqual(wanted);
          // The worst case was measured: the deco stop's row on two lines.
          if (stop === 'deco') expect.soft(stopLines[label], label).toBe(2);
        }
      });
    });
  }

  // Open pages against every control, at the sizes a phone takes. The panel
  // shares the HUD's column and has to stop above the dock and the D-pad.
  for (const [width, height] of [[844, 390], [667, 375], [390, 844], [1280, 720]]) {
    test.describe(`${width}x${height}`, () => {
      test.use({ viewport: { width, height } });

      test('no open page meets a control, and NDL stays visible', async ({ page }) => {
        await startSixCylinderDive(page);
        for (let step = 0; step < 4; step += 1) {
          await gasInfoToggle(page).click();
          await expect(gasInfoPanel(page)).toBeVisible();
          await expectHudClearOfControls(page);
          await expect(hudRow(page, 'ndl')).toBeVisible();
        }
      });
    });
  }

  // German runs longer than English. The controls hint is shown from 721 px
  // wide, and a German hint one line taller pushed the dock 16 px into the
  // open panel while every test above, in English, still passed (#198
  // pre-review).
  for (const [width, height] of [[844, 390], [1280, 720]]) {
    test.describe(`${width}x${height} in German`, () => {
      test.use({ viewport: { width, height }, locale: 'de-DE' });

      test('no open page meets a control', async ({ page }) => {
        await startSixCylinderDive(page, async (p) => {
          await p.getByRole('button', { name: 'Verstanden — Simulation starten' }).click();
          await p.locator('.setup-screen').waitFor();
        });
        await expect(page.locator('.controls-hint')).toContainText('BCD');
        // The pages are the dive computer's and read English, as the HUD
        // beside them does (#232); the button that opens them is a control
        // and keeps its German name.
        await expect(gasInfoToggle(page)).toHaveAccessibleName('Gasinformationen');
        await expect(gasInfoPanel(page)).toHaveAttribute('lang', 'en');
        await expect(hudRow(page, 'ndl').locator('dt')).toHaveText('No-decompression time');
        const titles = ['Cylinders 1–3', 'Cylinders 4–6', 'Tissue saturation', 'Decompression'];
        for (const title of titles) {
          await gasInfoToggle(page).click();
          await expect(gasInfoPanel(page)).toBeVisible();
          await expect(gasInfoHeading(page)).toHaveText(`Gas information · ${title}`);
          await expectHudClearOfControls(page);
        }
      });
    });
  }
});

// On a phone held upright the open page stands under the HUD and scrolls
// there; nothing in it takes focus, so the page itself is in the tab order
// (#348, WCAG 2.1.1), as the instructor panel is (#339). Chromium and
// Firefox make a scrolling region focusable by themselves; WebKit does not,
// and there Tab passed the page by. The arrow keys and WASD move the diver,
// so it scrolls by PageDown, as any scrolling region.
test.describe('the gas page by keyboard, on a phone held upright', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test('Tab reaches the open page, its focus shows, and PageDown scrolls it', async ({ page }) => {
    await startSixCylinderDive(page);
    await page.keyboard.press('i');
    await expect(gasInfoPanel(page)).toBeVisible();
    const scrolls = await gasInfoPanel(page).evaluate((element) => element.scrollHeight > element.clientHeight);
    expect(scrolls, 'the page scrolls at 320x568').toBe(true);
    const focused = () => gasInfoPanel(page).evaluate((element) => element === document.activeElement);
    for (let presses = 0; presses < 80 && !(await focused()); presses += 1) {
      await page.keyboard.press('Tab');
    }
    expect(await focused(), 'reached by Tab').toBe(true);
    expect(await gasInfoPanel(page).evaluate((element) => element.matches(':focus-visible'))).toBe(true);
    expect(await gasInfoPanel(page).evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe('none');
    await page.keyboard.press('PageDown');
    await expect.poll(() => gasInfoPanel(page).evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  });
});
