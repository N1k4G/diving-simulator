const { expect, test } = require('./helpers/pinned-seed.cjs');
const { beginDescent, descendTo, expectSetupWithoutGate, startDiveAndWaitForCanvas } = require('./helpers/start-dive.cjs');

// Legacy's instructor panel (#46), "PHYSICS LIVE" on L, in the migration
// client (#160): toggled by L or its button while diving, hidden under the
// gas information and the help, its values written every frame outside any
// live region and each toggle announced once. Its values and rules are
// tested in tests/unit/instructor-panel.test.ts (legacy's TC-46 cases).

const panel = (page) => page.locator('[data-instructor-panel]');
const toggle = (page) => page.locator('[data-instructor-toggle]');
const status = (page) => page.locator('[data-instructor-status]');
const row = (page, id) => panel(page).locator(`[data-instructor-row="${id}"] .instructor-value`);
const tec = (setup) => setup.locator('[data-setup-group=mode] [data-setup-option=tec]').check();

/** Counts the status region's writes from now on: one per toggle, none per frame. */
async function countWrites(page) {
  await status(page).evaluate((element) => {
    window.instructorWrites = 0;
    new MutationObserver((records) => {
      window.instructorWrites += records.length;
    }).observe(element, { childList: true, characterData: true, subtree: true });
  });
  return () => page.evaluate(() => window.instructorWrites);
}

test('by keyboard: L does nothing at the surface, toggles the panel while diving, which hides under the gas information and the help, and each toggle is announced once', async ({ page }) => {
  await page.goto('/dist/');
  await startDiveAndWaitForCanvas(page, tec);
  // TC-46-L-KEY-DIVING-ONLY: legacy's 'surface' state takes no L, and shows no button.
  await expect(toggle(page)).toBeHidden();
  await page.keyboard.press('l');
  await expect(panel(page)).toBeHidden();
  await expect(status(page)).toHaveText('');

  await descendTo(page, 2);
  // TC-46-DEFAULT-OFF: offered, and off.
  await expect(toggle(page)).toBeVisible();
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(panel(page)).toBeHidden();
  const writes = await countWrites(page);

  // TC-46-L-KEY-TOGGLE: l and L.
  await page.keyboard.press('l');
  await expect(page.getByRole('region', { name: 'PHYSICS LIVE' })).toBeVisible();
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(status(page)).toHaveText('Physics live shown');
  await expect(status(page)).toHaveAttribute('role', 'status');
  // The values are no live region; they follow the dive every frame.
  await expect(panel(page)).not.toHaveAttribute('aria-live', /.+/);
  await expect(panel(page)).not.toHaveAttribute('role', /.+/);
  const [depthM, pressureBar] = await page.evaluate(() => [
    Number.parseFloat(document.querySelector('.wreck-hud [data-hud-metric="depth"] dd').textContent),
    Number.parseFloat(document.querySelector('[data-instructor-row="pressure"] .instructor-value').textContent),
  ]);
  expect(Math.abs(pressureBar - (1 + depthM / 10))).toBeLessThan(0.02);
  await page.waitForTimeout(1000);
  expect(await writes()).toBe(1);

  await page.keyboard.press('L');
  await expect(panel(page)).toBeHidden();
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(status(page)).toHaveText('Physics live hidden');
  await page.keyboard.press('l');
  await expect(panel(page)).toBeVisible();
  expect(await writes()).toBe(3);

  // TC-46-HIDES-UNDER-HELP: under the gas information and the help, as
  // legacy's drawScene() skips it there, and back once they close.
  await page.keyboard.press('i');
  await expect(page.locator('[data-gas-info]')).toBeVisible();
  await expect(panel(page)).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('h');
  await expect(page.getByRole('dialog', { name: 'Controls' })).toBeVisible();
  await expect(page.locator('[data-help-row="instructor.open"]')).toContainText('Learn: physics live');
  await expect(panel(page)).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeVisible();
  // Only the toggles were announced.
  expect(await writes()).toBe(3);
});

const SAVE_KEY = 'diving-simulator.save-game';

/** The page's frames, stepped by hand (tests/shark.spec.js PIN_FRAMES). */
const PIN_FRAMES = () => {
  let now = 0;
  let queue = [];
  window.requestAnimationFrame = (callback) => queue.push(callback);
  window.cancelAnimationFrame = () => {};
  window.performance.now = () => now;
  window.__stepFrames = (frames) => {
    for (let i = 0; i < frames; i += 1) {
      now += 1000 / 60;
      const due = queue;
      queue = [];
      for (const callback of due) callback(now);
    }
  };
};

/** The save of a dive under way, taken once its clock has run, with `cylinders` on a technical dive. */
async function savedDive(page, mode, cylinders = 1) {
  await page.goto('/dist/');
  await page.locator('[data-accept-safety]').click();
  await page.locator(`[data-setup-group=mode] [data-setup-option=${mode}]`).check();
  for (let i = 1; i < cylinders; i += 1) await page.locator('[data-setup-tank-add]').click();
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await descendTo(page, 1);
  return page
    .waitForFunction((key) => {
      const parsed = JSON.parse(window.localStorage.getItem(key) ?? 'null');
      return parsed !== null && parsed.state.elapsedTimeS > 0 ? parsed : null;
    }, SAVE_KEY)
    .then((handle) => handle.jsonValue());
}

/** Resumes an edited save, on frames stepped by hand unless `live`. */
async function resume(page, saved, { live = false, hints = true } = {}) {
  if (!live) await page.addInitScript(PIN_FRAMES);
  await page.goto('/dist/');
  await page.evaluate(([key, value, quiet]) => {
    window.localStorage.setItem(key, value);
    if (quiet) window.localStorage.setItem('diveSim_hintsDone', '1');
    else window.localStorage.setItem('diveSim_hint_bcd', '1');
  }, [SAVE_KEY, JSON.stringify(saved), !hints]);
  // Read as the page opens, on the setup screen without the gate,
  // accepted earlier in this context (#305).
  await page.reload();
  await expectSetupWithoutGate(page);
  await page.locator('[data-resume-continue]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  if (!live) await page.evaluate(() => window.__stepFrames(10));
}

/**
 * Waits until the HUD's and the dock's heights on the side, and where the
 * onboarding hint ends (#271), which place the panel on a phone
 * (trackHudHeight, trackDockHeight, trackHintBottom), are theirs now: a
 * ResizeObserver writes them after the layout a resize starts, so where the
 * HUD and the dock keep their heights, the hint's end alone says it has run.
 * Polled on a timer, as some cases step the page's animation frames by hand.
 */
async function hudHeightSettled(page) {
  await page.waitForFunction(() => {
    const side = document.querySelector('.wreck-side');
    const hud = document.querySelector('.wreck-hud');
    const dock = document.querySelector('.wreck-dock');
    const hint = document.querySelector('[data-onboarding-hint]');
    const style = getComputedStyle(side);
    const hintBottom = hint.textContent === ''
      ? ''
      : `${Math.ceil(hint.getBoundingClientRect().bottom - side.getBoundingClientRect().top)}px`;
    return (
      style.getPropertyValue('--wreck-hud-height').trim() === `${hud.offsetHeight}px` &&
      style.getPropertyValue('--wreck-dock-height').trim() === `${dock.offsetHeight}px` &&
      style.getPropertyValue('--wreck-hint-bottom').trim() === hintBottom
    );
  }, undefined, { polling: 50 });
}

/** Resizes the page and waits for the panel's place to follow. */
async function resizeTo(page, width, height) {
  await page.setViewportSize({ width, height });
  await hudHeightSettled(page);
}

/**
 * What the panel hides or crowds, or what hides it: every HUD row topmost at
 * its left, middle and right; the onboarding hint's lines topmost; the
 * panel's heading topmost; the panel 8 px from every control; and its button
 * a 44 px target on screen, 8 px from its neighbours.
 */
function layoutProblems() {
  const problems = [];
  const topmost = (element, x, y, name) => {
    const hit = document.elementFromPoint(x, y);
    if (!element.contains(hit)) problems.push(`${name} under ${hit?.className ?? 'nothing'}`);
  };
  const hint = document.querySelector('[data-onboarding-hint]');
  hint.style.pointerEvents = 'auto';
  try {
    for (const cell of document.querySelectorAll('.wreck-hud > div:not([hidden]) > :is(dt, dd)')) {
      const r = cell.getBoundingClientRect();
      if (r.width === 0) continue;
      for (const x of [r.left + 2, r.left + r.width / 2, r.right - 2]) {
        topmost(cell, x, r.top + r.height / 2, `${cell.parentElement.dataset.hudMetric} ${cell.tagName}`);
      }
    }
    // A hint not drawn (a rebreather's on a short screen held upright, under
    // the open panel) is asserted by the test itself.
    const drawn = hint.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(hint);
    for (const line of drawn.width * drawn.height > 1 ? range.getClientRects() : []) {
      topmost(hint, line.left + line.width / 2, line.top + line.height / 2, 'a line of the hint');
    }
    const heading = document.querySelector('.instructor-heading').getBoundingClientRect();
    topmost(document.querySelector('.instructor-heading'), heading.left + 4, heading.top + heading.height / 2, 'the panel\'s heading');
    const box = document.querySelector('[data-instructor-panel]').getBoundingClientRect();
    // Rounded to a thousandth of a pixel: Firefox lays out in sixtieths and
    // hands rects back through single precision, so a panel ending at 712 px
    // reads 712.0000153 and an 8 px gap 7.99998 (#302). Chromium and WebKit
    // lay out in sixty-fourths, which a thousandth cannot move across 8.
    const gap = (a, b) => Math.round(1000 * Math.max(a.top - b.bottom, b.top - a.bottom, a.left - b.right, b.left - a.right)) / 1000;
    const button = document.querySelector('[data-instructor-toggle]');
    const own = button.getBoundingClientRect();
    if (own.width < 44 || own.height < 44) problems.push(`the button is ${own.width}x${own.height}`);
    if (own.left < 0 || own.right > window.innerWidth) problems.push('the button is off screen');
    for (const control of document.querySelectorAll('.wreck-shell button')) {
      if (control.getClientRects().length === 0) continue;
      const c = control.getBoundingClientRect();
      const name = control.getAttribute('aria-label') ?? control.textContent;
      if (gap(c, box) < 8) problems.push(`${name} ${Math.round(gap(c, box))} px from the panel`);
      if (control !== button && gap(c, own) < 8) problems.push(`${name} ${Math.round(gap(c, own))} px from the button`);
    }
  } finally {
    hint.style.pointerEvents = '';
  }
  return problems;
}

// German, at a paused safety stop at 9 m: the HUD at its tallest, with the
// stop row, and the stop's hint, the longest, beside it (tests/onboarding-hints.spec.js).
for (const mode of ['rec', 'ccr']) {
  test.describe(`in German, on a ${mode} dive at a paused safety stop`, () => {
    test.use({ locale: 'de-DE' });

    test('the panel shows legacy\'s values and covers no HUD row, hint or control at any size', async ({ page }) => {
      test.setTimeout(120_000);
      const saved = await savedDive(page, mode);
      const pressureBar = 1.9;
      Object.assign(saved.state, {
        depthM: 9,
        maxDepthM: 20,
        verticalVelocityMpm: 0,
        bcdGasSurfaceLiters: (7 + 2 - 3 - 5 * Math.pow(1 / pressureBar, 0.7)) * pressureBar,
        safetyStop: { needed: true, countdownStarted: true, remainingS: 172, paused: true, complete: false },
      });
      await resume(page, saved);
      await expect(page.locator('.wreck-hud [data-hud-metric="safetyStop"] dd')).toContainText('paused');
      await page.keyboard.press('l');
      await expect(page.getByRole('region', { name: 'PHYSIK LIVE' })).toBeVisible();
      await expect(status(page)).toHaveText('Physik live eingeblendet');
      // 1 + 9 / 10; the neutral BCD's 5.34 L at 1.9 bar is 2.81 L; AMV 15 × 1.9;
      // MOD of air at 1.4 bar, (1.4 / 0.21 - 1) × 10; END on air, the depth.
      // On the loop no open circuit is breathed: no consumption and no MOD,
      // never the setup cylinder's (#183, #192).
      await expect(row(page, 'pressure')).toHaveText('1,90 bar');
      await expect(row(page, 'bcd').locator('[aria-hidden=true]')).toHaveText('5,3 L / 2,8 L');
      await expect(row(page, 'bcd').locator('.visually-hidden')).toHaveText('Oberflächen-äquiv. 5,3 L, effektiv jetzt 2,8 L');
      await expect(row(page, 'consumption')).toHaveText(mode === 'ccr' ? '—' : '28,5 L/min (×1,9)');
      await expect(row(page, 'gas')).toHaveText(mode === 'ccr' ? /^MOD — \| END 9\sm \| N 0\s%$/ : /^MOD 57\sm \| END 9\sm \| N 0\s%$/);
      await expect(panel(page).locator('[data-instructor-row="pressure"] dt')).toHaveText('Umgebungsdruck');
      await expect(page.locator('[data-onboarding-hint]')).toContainText('Sicherheitsstopp');
      // 340x640: in the column beside the HUD the hint reaches past the HUD
      // on the linux runners' fonts; 320x568: under the HUD, beside Learn, it
      // is taller than Learn. The panel starts below it (#271). Under a
      // rebreather's HUD at 320x568 there is no room below it: the panel
      // takes its place, and the hint is not drawn but still announced.
      for (const [width, height] of [[844, 390], [667, 375], [390, 844], [375, 667], [360, 640], [340, 640], [320, 568], [1280, 720]]) {
        await resizeTo(page, width, height);
        expect(await page.evaluate(layoutProblems), `${width}x${height}`).toEqual([]);
        const hint = page.locator('[data-onboarding-hint]');
        await expect(hint, `${width}x${height}`).toContainText('Sicherheitsstopp');
        await expect(hint).toHaveAttribute('role', 'status');
        const box = await hint.boundingBox();
        // Sideways on a short screen the panel and the hint share one room
        // left of the pad (#256): the panel has it, the hint is announced.
        const sideways = height <= 600 && width > height;
        const notDrawn = sideways || (mode === 'ccr' && width === 320 && height === 568);
        expect(box.width * box.height > 1, `${width}x${height}: the hint drawn`).toBe(!notDrawn);
      }
    });
  });
}

/** The HUD's rows on screen, by name. */
const shownRows = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.wreck-hud > div')]
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => element.dataset.hudMetric));

const CYLINDER_ROWS = ['cylinder', 'oxygenCylinder', 'diluentCylinder'];
const LOOP_ROWS = ['setpoint', 'loopPo2', 'scrubber'];

// A rebreather's HUD left the open panel its padding alone, 24 px, between
// the HUD and the dock at 340x640 and 360x640 (#271). There it takes the
// cylinder rows' place, as the onboarding hint does on a short screen
// (#258), never a loop row's (owner, 2026-11-15), and only while no
// warning shows and no row is in its danger state.
test.describe('in German, on a ccr dive on the narrowest phones', () => {
  test.use({ locale: 'de-DE' });

  test('the open panel takes the cylinder rows\' place, never a loop row\'s, and has room for its rows', async ({ page }) => {
    test.setTimeout(120_000);
    const saved = await savedDive(page, 'ccr');
    Object.assign(saved.state, { depthM: 9, maxDepthM: 20, verticalVelocityMpm: 0 });
    await resume(page, saved, { hints: false });
    await resizeTo(page, 390, 844);
    const all = await shownRows(page);
    expect(all).toEqual(expect.arrayContaining([...LOOP_ROWS, ...CYLINDER_ROWS]));
    await page.keyboard.press('l');
    await expect(page.getByRole('region', { name: 'PHYSIK LIVE' })).toBeVisible();
    // Taller, there is room: every row stays.
    await hudHeightSettled(page);
    expect(await shownRows(page)).toEqual(all);
    for (const [width, height] of [[340, 640], [360, 640], [375, 667]]) {
      await resizeTo(page, width, height);
      expect(await shownRows(page), `${width}x${height}`).toEqual(all.filter((id) => !CYLINDER_ROWS.includes(id)));
      expect(await page.evaluate(layoutProblems), `${width}x${height}`).toEqual([]);
      // Its heading and its first row whole, where it had its padding alone;
      // the rest scrolls.
      const room = await panel(page).evaluate((element) => {
        const box = element.getBoundingClientRect();
        return element.querySelector('[data-instructor-row="pressure"]').getBoundingClientRect().bottom <= box.bottom;
      });
      expect(room, `${width}x${height}`).toBe(true);
    }
    // Closed, the rows are back.
    await page.keyboard.press('l');
    await expect(panel(page)).toBeHidden();
    await hudHeightSettled(page);
    expect(await shownRows(page)).toEqual(all);
  });

  test('with its O2 cylinder low, the open panel hides no row', async ({ page }) => {
    test.setTimeout(120_000);
    const saved = await savedDive(page, 'ccr');
    Object.assign(saved.state, { depthM: 9, maxDepthM: 20, verticalVelocityMpm: 0 });
    saved.state.ccr.oxygenCylinderPressureBar = 25;
    await resume(page, saved, { hints: false });
    await expect(page.locator('.wreck-hud [data-hud-metric="oxygenCylinder"]')).toHaveAttribute('data-danger', '');
    await resizeTo(page, 390, 844);
    const all = await shownRows(page);
    await page.keyboard.press('l');
    await expect(panel(page)).toBeVisible();
    for (const [width, height] of [[340, 640], [375, 667]]) {
      await resizeTo(page, width, height);
      expect(await shownRows(page), `${width}x${height}`).toEqual(all);
      expect(await page.evaluate(layoutProblems), `${width}x${height}`).toEqual([]);
    }
  });
});

// A short screen held upright, by touch, on a rebreather: under its twelve
// rows, Learn and the dock the open panel had its padding alone, 25 px and
// no row, 12 px from the BCD's inflate button at 375x553 on win32 fonts
// (#339). It takes the cylinder rows' place, as on a narrow phone (#271);
// while a warning or a danger row shows, every row stays (#258) and the
// panel is not drawn, still its region.
test.describe('by touch, in German, on a ccr dive on a short screen held upright', () => {
  test.use({ locale: 'de-DE', viewport: { width: 375, height: 553 }, hasTouch: true });

  const SHORT = [[375, 553], [320, 568]];
  const drawn = (page) => panel(page).evaluate((element) => {
    const box = element.getBoundingClientRect();
    return box.width * box.height > 1;
  });

  test('the open panel takes the cylinder rows\' place and has room for its heading', async ({ page }) => {
    test.setTimeout(120_000);
    const saved = await savedDive(page, 'ccr');
    Object.assign(saved.state, { depthM: 9, maxDepthM: 20, verticalVelocityMpm: 0 });
    await resume(page, saved, { hints: false });
    await expect(page.locator('.wreck-controls')).toBeVisible();
    await resizeTo(page, 390, 844);
    const all = await shownRows(page);
    await toggle(page).tap();
    await expect(panel(page)).toBeVisible();
    for (const [width, height] of SHORT) {
      await resizeTo(page, width, height);
      expect(await shownRows(page), `${width}x${height}`).toEqual(all.filter((id) => !CYLINDER_ROWS.includes(id)));
      expect(await drawn(page), `${width}x${height}`).toBe(true);
      expect(await page.evaluate(layoutProblems), `${width}x${height}`).toEqual([]);
      // Its heading whole, where it had its padding alone (25 px at
      // 375x553); its rows scroll under it.
      const room = await panel(page).evaluate((element) => {
        const box = element.getBoundingClientRect();
        const heading = element.querySelector('.instructor-heading').getBoundingClientRect();
        return {
          heading: heading.bottom <= box.bottom - parseFloat(getComputedStyle(element).paddingBottom),
          scrolls: element.scrollHeight > element.clientHeight && getComputedStyle(element).overflowY === 'auto',
          height: Math.round(box.height),
        };
      });
      expect(room.heading, `${width}x${height}: the heading whole`).toBe(true);
      expect(room.scrolls, `${width}x${height}: the rows scroll`).toBe(true);
      expect(room.height, `${width}x${height}: the panel's height`).toBeGreaterThanOrEqual(60);
    }
    await toggle(page).tap();
    await expect(panel(page)).toBeHidden();
    await hudHeightSettled(page);
    expect(await shownRows(page)).toEqual(all);
  });

  test('with its O2 cylinder low every row stays and the open panel is not drawn, still its region', async ({ page }) => {
    test.setTimeout(120_000);
    const saved = await savedDive(page, 'ccr');
    Object.assign(saved.state, { depthM: 9, maxDepthM: 20, verticalVelocityMpm: 0 });
    saved.state.ccr.oxygenCylinderPressureBar = 25;
    await resume(page, saved, { hints: false });
    await expect(page.locator('.wreck-hud [data-hud-metric="oxygenCylinder"]')).toHaveAttribute('data-danger', '');
    await expect(page.locator('.wreck-controls')).toBeVisible();
    await resizeTo(page, 390, 844);
    const all = await shownRows(page);
    await toggle(page).tap();
    await expect(panel(page)).toBeVisible();
    expect(await drawn(page)).toBe(true);
    for (const [width, height] of SHORT) {
      await resizeTo(page, width, height);
      expect(await shownRows(page), `${width}x${height}`).toEqual(all);
      expect(await drawn(page), `${width}x${height}`).toBe(false);
      // Still the region a screen reader reads, with its values.
      await expect(page.getByRole('region', { name: 'PHYSIK LIVE' })).toBeAttached();
      await expect(row(page, 'pressure')).toHaveText('1,90 bar');
      await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
      // It is in the tab order (it scrolls), so with the keyboard's focus
      // it is drawn: focus is never on something unseen (WCAG 2.2 AA).
      const focused = () => panel(page).evaluate((element) => element === document.activeElement);
      for (let presses = 0; presses < 60 && !(await focused()); presses += 1) {
        await page.keyboard.press('Tab');
      }
      expect(await focused(), `${width}x${height}: reached by Tab`).toBe(true);
      expect(await drawn(page), `${width}x${height}: focused by Tab`).toBe(true);
      await panel(page).evaluate((element) => element.blur());
      expect(await drawn(page), `${width}x${height}: blurred`).toBe(false);
    }
    // Where there is room it is drawn again.
    await resizeTo(page, 390, 844);
    expect(await drawn(page)).toBe(true);
    expect(await page.evaluate(layoutProblems)).toEqual([]);
    // A tap focuses it too, but shows no focus: tapped, it is still not drawn
    // where no room is left, not a strip with no row (#339).
    await panel(page).tap();
    expect(await panel(page).evaluate((element) => element === document.activeElement)).toBe(true);
    await resizeTo(page, 375, 553);
    expect(await drawn(page), '375x553: tapped').toBe(false);
  });
});

// Six cylinders on a technical dive wrap the dock to three rows below 356px
// wide, its tallest on a phone held upright, where the panel stands below the
// HUD across the side (#328). Without a hint: where one shows at 340x640 the
// panel covers its last line on the linux runners' fonts, as at 320x568 on
// win32 (docs/decisions.md rule 4, #271), which is the panel's place under the
// HUD, not the dock's room.
test.describe('in German, on a technical dive with six cylinders', () => {
  test.use({ locale: 'de-DE' });

  test('the open panel stands 8 px clear of the dock however many rows it wraps to (#328)', async ({ page }) => {
    test.setTimeout(120_000);
    const saved = await savedDive(page, 'tec', 6);
    const pressureBar = 1.9;
    Object.assign(saved.state, {
      depthM: 9,
      maxDepthM: 20,
      verticalVelocityMpm: 0,
      bcdGasSurfaceLiters: (7 + 2 - 3 - 5 * Math.pow(1 / pressureBar, 0.7)) * pressureBar,
    });
    await resume(page, saved, { hints: false });
    await page.keyboard.press('l');
    await expect(page.getByRole('region', { name: 'PHYSIK LIVE' })).toBeVisible();
    await expect(page.locator('.wreck-tank')).toHaveCount(6);
    for (const [width, height] of [[340, 640], [350, 700], [355, 740], [360, 640], [390, 844]]) {
      await resizeTo(page, width, height);
      expect(await page.evaluate(layoutProblems), `${width}x${height}`).toEqual([]);
    }
    // The case it is for: three rows of two at 340x640.
    await resizeTo(page, 340, 640);
    const rows = await page.locator('.wreck-tank').evaluateAll((buttons) => new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().top))).size);
    expect(rows).toBe(3);
  });
});

/**
 * Where the panel meets the diver, at each route position given, facing
 * either way, at every whole depth from the surface to the seabed, 66 m
 * (#240). The diver is placed as the wreck camera places it
 * (src/render/camera.ts): 58 m across, the focus 8 m ahead and held within
 * the site's bounds, x -21 to 181 for the -50 to 210 m the camera may show
 * around the -40 to 200 m site, and depth -6 to
 * 68, or following the diver down from the sky where the view is taller; its body
 * (src/render/pixi-renderer.ts) from 2.15 m behind its centre to 1.2 m ahead,
 * 0.53 m above to 0.62 m below. With `side`, only the positions and facings
 * where a wide screen's panel may stand on that side (instructorSide,
 * src/app/instructor-panel.ts): at the right while no part of the body is
 * more than 0.25 m past 0.675 of the stage, at the left once any is past it.
 */
function panelOverDiver([positions, side = null]) {
  const viewport = document.querySelector('[data-wreck-viewport]').getBoundingClientRect();
  const panel = document.querySelector('[data-instructor-panel]').getBoundingClientRect();
  const scale = viewport.width / 58;
  const halfHeightM = viewport.height / scale / 2;
  const clamp = (value, low, high, middle) => (low > high ? middle : Math.min(high, Math.max(low, value)));
  const hits = [];
  let probed = 0;
  for (const positionM of positions) {
    for (const facing of [1, -1]) {
      const wantedX = positionM + facing * 8;
      const focusX = clamp(wantedX, -21, 181, 80);
      const bodyRightM = positionM - (focusX - 29) + (facing > 0 ? 1.2 : 2.15);
      if (side === 'right' && bodyRightM > 0.675 * 58 + 0.25) continue;
      if (side === 'left' && bodyRightM <= 0.675 * 58) continue;
      probed += 1;
      for (let depthM = 0; depthM <= 66; depthM += 1) {
        const focusY = clamp(depthM, -6 + halfHeightM, 68 - halfHeightM, Math.max(-6 + halfHeightM, depthM));
        const x = viewport.left + viewport.width / 2 + (positionM - focusX) * scale;
        const y = viewport.top + viewport.height / 2 + (depthM - focusY) * scale;
        const left = x - (facing > 0 ? 2.15 : 1.2) * scale;
        const right = x + (facing > 0 ? 1.2 : 2.15) * scale;
        if (left < panel.right && right > panel.left && y - 0.53 * scale < panel.bottom && y + 0.62 * scale > panel.top) {
          hits.push(`x ${positionM} facing ${facing} at ${depthM} m`);
        }
      }
    }
  }
  return { probed, hits };
}

/** The diver's positions, every whole metre of the site from -40 to 200 m (src/sites/wreck-site.ts, #240). */
const ROUTE_M = Array.from({ length: 241 }, (_, index) => -40 + index);

test('the panel stands over no part of the diver wherever the camera leads it, either way it faces, at any depth', async ({ page }) => {
  test.setTimeout(120_000);
  const saved = await savedDive(page, 'rec');
  // On the vehicle deck, where legacy's wreck-thirds recorded x 50 at 32 m (docs/decisions.md, #222).
  Object.assign(saved.session, { routePositionM: 50 });
  Object.assign(saved.state, { depthM: 32, maxDepthM: 32, verticalVelocityMpm: 0 });
  await resume(page, saved, { hints: false });
  await expect(page.locator('.wreck-hud [data-hud-metric="zone"] dd')).toHaveText('Vehicle deck');
  await page.keyboard.press('l');
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('.wreck-shell')).toHaveAttribute('data-instructor-side', 'right');
  // Wide screens, the panel at the stage's right: every position up to the
  // far end's x 190 facing right and x 189 facing left, where the camera
  // holds its focus and the diver drifts right (#271). At the near end it
  // drifts left, under the HUD, which is older than the panel. Stages up to
  // 720 px wide that are squarer than 58/74, or exactly that (580x740), have
  // it there too: the camera draws a diver near the seabed in their lower
  // half (#335).
  const WIDE = [[1280, 720], [1366, 768], [1440, 900], [1920, 1080], [800, 700], [720, 900], [700, 650], [600, 700], [500, 620], [580, 740]];
  for (const [width, height] of WIDE) {
    await resizeTo(page, width, height);
    const { probed, hits } = await page.evaluate(panelOverDiver, [ROUTE_M, 'right']);
    expect(probed, `${width}x${height}`).toBe(231 + 230);
    expect(hits, `${width}x${height}`).toEqual([]);
    expect(await page.evaluate(layoutProblems), `${width}x${height}`).toEqual([]);
  }
  // Phones in portrait: the panel is below the diver's lowest line, so the
  // whole route, wherever the camera holds its focus sideways.
  for (const [width, height] of [[390, 844], [375, 667], [360, 640], [340, 640]]) {
    await resizeTo(page, width, height);
    const { probed, hits } = await page.evaluate(panelOverDiver, [ROUTE_M, false]);
    expect(probed, `${width}x${height}`).toBe(2 * ROUTE_M.length);
    expect(hits, `${width}x${height}`).toEqual([]);
    expect(await page.evaluate(layoutProblems), `${width}x${height}`).toEqual([]);
  }

  // At the route's far end the panel stands at the stage's left, clear of
  // the diver at every position from which it stands there (#271).
  Object.assign(saved.session, { routePositionM: 199, facing: -1 });
  Object.assign(saved.state, { depthM: 12, maxDepthM: 32 });
  await resume(page, saved, { hints: false });
  await page.keyboard.press('l');
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('.wreck-shell')).toHaveAttribute('data-instructor-side', 'left');
  for (const [width, height] of WIDE) {
    await resizeTo(page, width, height);
    const { probed, hits } = await page.evaluate(panelOverDiver, [ROUTE_M, 'left']);
    expect(probed, `${width}x${height}`).toBe(11 + 11);
    expect(hits, `${width}x${height}`).toEqual([]);
    expect(await page.evaluate(layoutProblems), `${width}x${height}`).toEqual([]);
  }
});

// Legacy's drill decision and debriefing are its 'drill' state, not
// 'diving' (src/game-loop.js _openDrillOverlay, dismissDrillDebrief), so
// its L does nothing and drawScene() draws no panel there.
test('a training drill hides the panel and its button and takes no L, and the panel is back after it', async ({ page }) => {
  test.setTimeout(120_000);
  const saved = await savedDive(page, 'rec');
  const pressureBar = 1 + 20 / 10;
  // Where a drill may fire (tests/drills.spec.js): 4 dive minutes in, neutral at 20 m.
  Object.assign(saved.state, {
    depthM: 20,
    maxDepthM: 20,
    elapsedTimeS: 240,
    verticalVelocityMpm: 0,
    bcdGasSurfaceLiters: (7 + 2 - 3 - 5 * Math.pow(1 / pressureBar, 0.7)) * pressureBar,
  });
  await page.addInitScript(PIN_FRAMES);
  await page.goto('/dist/');
  await page.evaluate(([key, value]) => {
    window.localStorage.setItem(key, value);
    window.localStorage.setItem('diveSim_hintsDone', '1');
  }, [SAVE_KEY, JSON.stringify(saved)]);
  // Read as the page opens, on the setup screen without the gate,
  // accepted earlier in this context (#305).
  await page.reload();
  await expectSetupWithoutGate(page);
  await page.locator('[data-setup-drills]').click();
  await page.locator('[data-resume-continue]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await page.evaluate(() => window.__stepFrames(1));
  await page.keyboard.press('l');
  await expect(panel(page)).toBeVisible();

  const decision = page.locator('[data-drill-overlay]');
  await page.waitForFunction(() => {
    window.__stepFrames(5);
    return document.querySelector('[data-drill-overlay]')?.open === true;
    // Polled on a timer: the page's animation frames are the test's.
  }, undefined, { polling: 50, timeout: 60_000 });
  await expect(decision).toBeVisible();
  await expect(panel(page)).toBeHidden();
  await expect(toggle(page)).toBeHidden();
  await page.keyboard.press('l');
  await page.keyboard.press('1');
  await page.evaluate(() => window.__stepFrames(2));
  await expect(panel(page)).toBeHidden();
  await page.keyboard.press('l');
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.__stepFrames(2));
  await expect(decision).not.toBeVisible();
  // Still on: neither L under the drill toggled it.
  await expect(panel(page)).toBeVisible();
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(status(page)).toHaveText('Physics live shown');
});

test.describe('by touch, in German, on a phone', () => {
  test.use({ locale: 'de-DE', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('its button, offered only under water, is a 44 px target that toggles the panel', async ({ page }) => {
    const saved = await savedDive(page, 'rec');
    await resume(page, saved, { live: true, hints: false });
    await expect(toggle(page)).toBeVisible();
    await expect(toggle(page)).toHaveAccessibleName('Lernen: Physik live');
    await toggle(page).tap();
    await expect(page.getByRole('region', { name: 'PHYSIK LIVE' })).toBeVisible();
    await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(status(page)).toHaveText('Physik live eingeblendet');
    await hudHeightSettled(page);
    expect(await page.evaluate(layoutProblems)).toEqual([]);
    await toggle(page).tap();
    await expect(panel(page)).toBeHidden();
    await expect(status(page)).toHaveText('Physik live ausgeblendet');
  });
});

// A tablet's split screen or a small window, squarer than 58/74 and up to
// 720 px wide, with the D-pad shown: the panel beside the diver, at the
// stage's right and, at the route's far end, at its left (#335), on a
// rebreather, whose HUD and dock are the tallest, covers no HUD row and
// stands 8 px clear of every control.
test.describe('by touch, on a squarer stage up to 720 px wide', () => {
  test.use({ locale: 'de-DE', viewport: { width: 700, height: 650 }, hasTouch: true });

  test('the panel stands beside the diver, clear of the HUD, the D-pad and the dock, at either side', async ({ page }) => {
    test.setTimeout(120_000);
    const saved = await savedDive(page, 'ccr');
    for (const [positionM, facing, side] of [[50, 1, 'right'], [199, -1, 'left']]) {
      Object.assign(saved.session, { routePositionM: positionM, facing });
      Object.assign(saved.state, { depthM: 12, maxDepthM: 32, verticalVelocityMpm: 0 });
      await resume(page, saved, { hints: false });
      await toggle(page).tap();
      await expect(panel(page)).toBeVisible();
      await expect(page.locator('.wreck-shell')).toHaveAttribute('data-instructor-side', side);
      await expect(page.locator('.wreck-controls')).toBeVisible();
      for (const [width, height] of [[720, 900], [700, 650], [600, 700], [500, 620]]) {
        await resizeTo(page, width, height);
        expect(await page.evaluate(layoutProblems), `${side} ${width}x${height}`).toEqual([]);
        // Beside the diver it takes no HUD row's place, as on a wide screen;
        // under the HUD, at the left below 640 px, the cylinder rows', as on
        // a phone, never a loop row's.
        const rows = await shownRows(page);
        expect(rows, `${side} ${width}x${height}`).toEqual(expect.arrayContaining(LOOP_ROWS));
        const underHud = side === 'left' && width < 640;
        for (const row of CYLINDER_ROWS.filter((name) => name !== 'cylinder')) {
          expect(rows.includes(row), `${side} ${width}x${height}: ${row}`).toBe(!underHud);
        }
        const box = await panel(page).boundingBox();
        expect(box.width, `${side} ${width}x${height}: the panel's width`).toBeGreaterThanOrEqual(120);
        expect(box.height, `${side} ${width}x${height}: the panel's height`).toBeGreaterThanOrEqual(120);
      }
    }
  });
});

test('TC-46-DEFAULT-OFF: a new dive keeps the panel on, as legacy\'s resetDive() keeps instructorMode, and a new page starts with it off', async ({ page }) => {
  test.setTimeout(120_000);
  const saved = await savedDive(page, 'rec');
  // A dive past 2 m and half a minute, a metre under: up with W, it ends at the surface.
  Object.assign(saved.state, { depthM: 1, maxDepthM: 5, elapsedTimeS: 120, verticalVelocityMpm: 0 });
  await resume(page, saved, { live: true, hints: false });
  await page.keyboard.press('l');
  await expect(panel(page)).toBeVisible();
  await page.keyboard.down('w');
  await page.locator('[data-post-dive]').waitFor({ timeout: 60_000 });
  await page.keyboard.up('w');
  await page.locator('[data-dive-again]').click();
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  // At the surface it is neither offered nor shown, then back with the dive.
  await expect(toggle(page)).toBeHidden();
  await expect(panel(page)).toBeHidden();
  await beginDescent(page);
  await expect(panel(page)).toBeVisible();
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');

  // The gate was accepted before the first dive, so the load opens on the setup (#305).
  await page.reload();
  await expectSetupWithoutGate(page);
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await descendTo(page, 1);
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(panel(page)).toBeHidden();
});
