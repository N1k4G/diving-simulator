const path = require('node:path');
const { expect, test } = require('./helpers/pinned-seed.cjs');
const { beginDescent, descendTo } = require('./helpers/start-dive.cjs');

// The platform's back (#296, #137 A6). In the browser no handler is ever
// asked, and dist/ carries no hook to press one (the Definition of done), so
// this spec builds tests/back-harness/ from the same sources: bootstrap.ts
// with a BackHandlerStack for the platform's back, which `pressBack()` asks
// as a native shell's back would. It returns false where the platform's
// default, leaving the app, would apply.

const root = path.resolve(__dirname, '..');
let harness = '';

test.beforeAll(async ({}, workerInfo) => {
  const { build } = await import('vite');
  const outDir = `test-results/back-harness-${workerInfo.workerIndex}`;
  await build({
    configFile: false,
    root,
    base: './',
    logLevel: 'error',
    build: {
      outDir: path.join(root, outDir),
      emptyOutDir: true,
      rollupOptions: { input: path.join(root, 'tests/back-harness/index.html') },
    },
  });
  harness = `/${outDir}/tests/back-harness/index.html`;
});

const SAVE_KEY = 'diving-simulator.save-game';
const pressBack = (page) => page.evaluate(() => window.pressBack());
const handlerCount = (page) => page.evaluate(() => window.backHandlerCount());
const help = (page) => page.locator('[data-help-overlay]');
const gasPage = (page) => page.locator('[data-gas-info]');
const panel = (page) => page.locator('[data-instructor-panel]');

async function openOnGate(page) {
  await page.goto(harness);
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await page.locator('[data-accept-safety]').waitFor();
}

async function startTecDive(page, configure) {
  await page.locator('[data-accept-safety]').click();
  await page.locator('.setup-screen').waitFor();
  await page.locator('[data-setup-group=mode] [data-setup-option=tec]').check();
  if (configure) await configure(page);
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
}

/**
 * Starts a dive (recreational unless `mode` says), edits its save with
 * `edit` and resumes it, with the hints dismissed and Training Drills
 * switched as `drills` says.
 */
async function resumeEditedDive(page, edit, drills = false, mode = null) {
  await openOnGate(page);
  await page.locator('[data-accept-safety]').click();
  if (mode) await page.locator(`[data-setup-group=mode] [data-setup-option=${mode}]`).check();
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await descendTo(page, 1);
  const saved = await page
    .waitForFunction((key) => {
      const parsed = JSON.parse(window.localStorage.getItem(key) ?? 'null');
      return parsed !== null && parsed.state.elapsedTimeS > 0 ? parsed : null;
    }, SAVE_KEY)
    .then((handle) => handle.jsonValue());
  edit(saved.state);
  await page.goto(harness);
  await page.evaluate(([key, value]) => {
    window.localStorage.setItem(key, value);
    window.localStorage.setItem('diveSim_hintsDone', '1');
  }, [SAVE_KEY, JSON.stringify(saved)]);
  await page.reload();
  await page.locator('[data-resume-continue]').waitFor();
  if (drills) await page.locator('[data-setup-drills]').click();
  await page.locator('[data-resume-continue]').click();
}

test('back closes the help, then the gas page, then the instructor panel, and with nothing open pauses the dive', async ({ page }) => {
  await openOnGate(page);
  await startTecDive(page);
  await descendTo(page, 2);
  expect(await handlerCount(page)).toBe(1);

  // The panel, the gas page over it, the help over both.
  await page.keyboard.press('l');
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('i');
  await expect(gasPage(page)).toBeVisible();
  await expect(panel(page)).toBeHidden();
  await page.keyboard.press('h');
  await expect(help(page)).toBeVisible();

  expect(await pressBack(page)).toBe(true);
  await expect(help(page)).toBeHidden();
  await expect(gasPage(page)).toBeVisible();

  expect(await pressBack(page)).toBe(true);
  await expect(gasPage(page)).toBeHidden();
  await expect(panel(page)).toBeVisible();

  expect(await pressBack(page)).toBe(true);
  await expect(panel(page)).toBeHidden();
  await expect(page.locator('[data-instructor-toggle]')).toHaveAttribute('aria-pressed', 'false');

  // Nothing open: the help, which says the dive is paused, and stops it.
  expect(await pressBack(page)).toBe(true);
  await expect(help(page)).toBeVisible();
  await expect(help(page).locator('.help-paused')).toBeVisible();
  const time = await page.locator('.wreck-hud [data-hud-metric="time"] dd').textContent();
  await page.waitForTimeout(1500);
  await expect(page.locator('.wreck-hud [data-hud-metric="time"] dd')).toHaveText(time);

  // Back again closes it, and the dive goes on; back never leaves the dive.
  expect(await pressBack(page)).toBe(true);
  await expect(help(page)).toBeHidden();
  await expect(page.locator('.wreck-hud [data-hud-metric="time"] dd')).not.toHaveText(time, { timeout: 10_000 });
  expect(await handlerCount(page)).toBe(1);
});

test('back on the gate and the setup screen is the platform\'s; on the safety text it returns to the setup screen', async ({ page }) => {
  await openOnGate(page);
  expect(await handlerCount(page)).toBe(0);
  expect(await pressBack(page)).toBe(false);
  await expect(page.locator('[data-accept-safety]')).toBeVisible();

  await page.locator('[data-accept-safety]').click();
  await page.locator('.setup-screen').waitFor();
  expect(await handlerCount(page)).toBe(0);
  expect(await pressBack(page)).toBe(false);
  await expect(page.locator('.setup-screen')).toBeVisible();

  await page.locator('[data-setup-safety]').click();
  await page.locator('[data-safety-review]').waitFor();
  expect(await pressBack(page)).toBe(true);
  await page.locator('.setup-screen').waitFor();
  await expect(page.locator('[data-setup-safety]')).toBeFocused();
  expect(await handlerCount(page)).toBe(0);
  expect(await pressBack(page)).toBe(false);
});

test('back on the game over is Retry, to the setup screen as it was, and each dive has one handler', async ({ page }) => {
  await openOnGate(page);
  // A 0% oxygen mix goes hypoxic at once and fails in about 10 s
  // (tests/game-over.spec.js).
  await startTecDive(page, async () => {
    await page.locator('[data-setup-option=tec]').evaluate((el) => el.blur());
    for (let i = 0; i < 25; i += 1) await page.keyboard.press('ArrowLeft');
    await expect(page.locator('[data-setup-value=oxygen]')).toContainText('0');
  });
  await beginDescent(page);
  expect(await handlerCount(page)).toBe(1);

  await expect(page.locator('[data-game-over]')).toBeVisible({ timeout: 30_000 });
  // The dive's handler went with it; the game over's is its own.
  expect(await handlerCount(page)).toBe(1);
  expect(await pressBack(page)).toBe(true);
  await page.locator('.setup-screen').waitFor();
  await expect(page.locator('[data-game-over]')).toHaveCount(0);
  await expect(page.locator('[data-setup-group=mode] [data-setup-option=tec]')).toBeChecked();
  await expect(page.locator('[data-setup-value=oxygen]')).toContainText('0');
  // The start destination: back there is the platform's.
  expect(await handlerCount(page)).toBe(0);
  expect(await pressBack(page)).toBe(false);
  await expect(page.locator('.setup-screen')).toBeVisible();

  // The next dive has one handler, and Retry by its button removes the game
  // over's as back does.
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  expect(await handlerCount(page)).toBe(1);
  await beginDescent(page);
  await expect(page.locator('[data-game-over]')).toBeVisible({ timeout: 30_000 });
  await page.locator('[data-retry]').click();
  await page.locator('.setup-screen').waitFor();
  expect(await handlerCount(page)).toBe(0);
});

// On a rebreather on a short screen held upright a warning leaves the open
// panel announced but not drawn (#339). Back passes it by, as a panel not
// there, and pauses: the panel stays on, drawn again once there is room.
test('back passes an instructor panel that is on but not drawn, and pauses the dive', async ({ page }) => {
  await resumeEditedDive(page, (state) => {
    Object.assign(state, { depthM: 9, maxDepthM: 20, verticalVelocityMpm: 0 });
    state.ccr.oxygenCylinderPressureBar = 25;
  }, false, 'ccr');
  await expect(page.locator('.wreck-hud [data-hud-metric="oxygenCylinder"]')).toHaveAttribute('data-danger', '');
  await page.keyboard.press('l');
  await expect(page.locator('[data-instructor-toggle]')).toHaveAttribute('aria-pressed', 'true');
  await page.setViewportSize({ width: 375, height: 553 });
  await expect.poll(() => panel(page).evaluate((element) => {
    const box = element.getBoundingClientRect();
    return box.width * box.height > 1;
  })).toBe(false);
  expect(await pressBack(page)).toBe(true);
  await expect(help(page)).toBeVisible();
  await expect(page.locator('[data-instructor-toggle]')).toHaveAttribute('aria-pressed', 'true');
  expect(await pressBack(page)).toBe(true);
  await expect(help(page)).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel(page)).toBeVisible();
});

test('back holds a drill\'s decision and ends its debriefing, as its Continue does', async ({ page }) => {
  // Neutral at 20 m four minutes in, where a drill may fire (tests/drills.spec.js).
  await resumeEditedDive(page, (state) => {
    const pressureBar = 1 + 20 / 10;
    Object.assign(state, {
      depthM: 20,
      maxDepthM: 20,
      elapsedTimeS: 240,
      verticalVelocityMpm: 0,
      bcdGasSurfaceLiters: (7 + 2 - 3 - 5 * Math.pow(1 / pressureBar, 0.7)) * pressureBar,
    });
  }, true);
  const decision = page.locator('[data-drill-overlay][data-phase=overlay]');
  await expect(decision).toBeVisible({ timeout: 20_000 });
  expect(await pressBack(page)).toBe(true);
  await page.waitForTimeout(500);
  await expect(decision).toBeVisible();
  await expect(help(page)).toBeHidden();

  await page.keyboard.press('1');
  const debrief = page.locator('[data-drill-overlay][data-phase=debrief]');
  await expect(debrief).toBeVisible();
  expect(await pressBack(page)).toBe(true);
  await expect(page.locator('[data-drill-overlay]')).toBeHidden();
  await expect(help(page)).toBeHidden();
});

test('back on the debriefing closes its help, then is Dive again, to the setup screen', async ({ page }) => {
  // A dive ended at the surface, as tests/help-overlay.spec.js builds one.
  await resumeEditedDive(page, (state) => {
    const endS = 1530;
    const profile = [];
    for (let t = 0; t <= endS; t += 2) {
      const depthM = Math.min(18, t < 120 ? (18 * t) / 120 : t < endS - 150 ? 18 : Math.max(0, (18 * (endS - t)) / 150));
      profile.push({ elapsedTimeS: t, depthM, ceilingM: 0 });
    }
    Object.assign(state, {
      elapsedTimeS: endS, depthM: 0.1, maxDepthM: 18, verticalVelocityMpm: 0, completed: true,
      thirds: { startingGasL: 0, turnWarned: false, reserveHit: false },
      safetyStop: { needed: true, countdownStarted: true, remainingS: 150, paused: true, complete: false },
    });
    Object.assign(state.log, {
      entries: [{ kind: 'safety-stop-skipped', elapsedTimeS: endS, value: 0 }],
      ascentRateMpm: 0, fastAscentS: 0, fastAscentPeakMpm: 0, fastAscentLatched: false,
      ceilingViolationS: 0, ceilingViolationLatched: false,
      depthTimeMS: 16 * (endS - 60), submergedS: endS - 60, profile, profileTimerS: 0, lastCeilingM: 0,
    });
  });
  await page.locator('[data-post-dive]').waitFor();
  await page.locator('[data-post-dive] [data-help-open]').click();
  await expect(help(page)).toBeVisible();
  expect(await pressBack(page)).toBe(true);
  await expect(help(page)).toBeHidden();
  await expect(page.locator('[data-post-dive]')).toBeVisible();
  expect(await pressBack(page)).toBe(true);
  await page.locator('.setup-screen').waitFor();
  await expect(page.locator('[data-post-dive]')).toHaveCount(0);
  await expect(help(page)).toHaveCount(0);
  expect(await handlerCount(page)).toBe(0);
  expect(await pressBack(page)).toBe(false);
});
