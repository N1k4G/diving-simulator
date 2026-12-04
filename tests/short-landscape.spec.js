const { expect, test } = require('./helpers/pinned-seed.cjs');
const { descendTo, expectSetupWithoutGate } = require('./helpers/start-dive.cjs');

// The dive on a phone held sideways (#256). Until here the shell was held at
// its 34rem minimum, taller than the screen: the page scrolled and the D-pad,
// the dock and an open gas page stood below the fold. The dive now fits the
// screen, at the HUD's tallest (German, a rebreather, the stop's row, a
// warning, a danger row) with a page open: nothing scrolls, every control is
// 44 px and 8 px from every other control and block, NDL and depth stay
// visible and topmost, and every control the dive shows upright is there
// (legacy keeps the pad, the setpoint and bailout buttons and the cylinders
// on screen with any page open, src/touch.js).

const SAVE_KEY = 'diving-simulator.save-game';

/** The page's frames, stepped by hand (tests/onboarding-hints.spec.js PIN_FRAMES). */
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

/**
 * The fonts a Linux runner draws are wider than Windows' (CI's linux numbers
 * are reproduced with Verdana and Lucida Console, the metrics of DejaVu
 * Sans), so every test runs on them wherever it runs: the rows that wrap
 * there and the ones that do not stand the same on both. The desktop test
 * below keeps them too.
 */
const widerFonts = (page) =>
  page.addStyleTag({
    content: ':root, body, .wreck-shell { font-family: Verdana, "DejaVu Sans", sans-serif !important; } .wreck-hud dd { font-family: "Lucida Console", "DejaVu Sans Mono", monospace !important; }',
  });

/**
 * A German dive in `mode` resumed at 9 m, neutral, its safety stop paused
 * (the stop's row shows), on frames stepped by hand. With `hint` the BCD hint
 * is marked seen, so the first hint is the safety stop's, the longest in
 * German; without, no hint shows. `edit` changes the saved state first.
 */
async function resume(page, mode, { hint = false, edit = () => {}, stopRow = true } = {}) {
  await page.goto('/dist/');
  await page.locator('[data-accept-safety]').click();
  await page.locator(`[data-setup-group=mode] [data-setup-option=${mode}]`).check();
  if (mode === 'tec') {
    for (let i = 0; i < 5; i += 1) await page.locator('[data-setup-tank-add]').click();
  }
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await descendTo(page, 1);
  const saved = await page
    .waitForFunction((key) => {
      const parsed = JSON.parse(window.localStorage.getItem(key) ?? 'null');
      return parsed !== null && parsed.state.elapsedTimeS > 0 ? parsed : null;
    }, SAVE_KEY)
    .then((handle) => handle.jsonValue());
  const pressureBar = 1 + 9 / 10;
  Object.assign(saved.state, {
    depthM: 9,
    maxDepthM: 20,
    verticalVelocityMpm: 0,
    bcdGasSurfaceLiters: (7 + 2 - 3 - 5 * Math.pow(1 / pressureBar, 0.7)) * pressureBar,
    safetyStop: { needed: true, countdownStarted: true, remainingS: 172, paused: true, complete: false },
  });
  edit(saved.state, saved.session);
  await page.addInitScript(PIN_FRAMES);
  await page.goto('/dist/');
  await page.evaluate(([key, value, seen]) => {
    window.localStorage.setItem(key, value);
    window.localStorage.setItem(seen ? 'diveSim_hint_bcd' : 'diveSim_hintsDone', '1');
  }, [SAVE_KEY, JSON.stringify(saved), hint]);
  await page.reload();
  await expectSetupWithoutGate(page);
  await page.locator('[data-resume-continue]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await widerFonts(page);
  await page.evaluate(() => window.__stepFrames(10));
  if (stopRow) await expect(page.locator('.wreck-hud [data-hud-metric="safetyStop"] dd')).toContainText('paused');
}

/**
 * The short landscape screens: the phones the issue names, and the side
 * insets of a cutout (47 px on an iPhone 12-14, 59 px on the 852 and 932 px
 * Pro models) with a gesture bar. Every open page shows all of its rows as
 * well (#349), with every HUD row in place, on every one of them. `danger` is
 * the same with a row in its danger state, where every HUD row stays and the
 * room is shorter by the cylinder rows': the page is whole down to 640x360,
 * and at 568x320 it scrolls in the room that is left (a rebreather's loop
 * page with its O2 cylinder low shows 68 of 94 px on the Linux CI fonts) and keeps 40 px.
 */
const SIZES = [
  { width: 844, height: 390, inset: 0, whole: true, danger: true },
  { width: 844, height: 390, inset: 59, whole: true, danger: true },
  { width: 812, height: 375, inset: 47, whole: true, danger: true },
  { width: 667, height: 375, inset: 0, whole: true, danger: true },
  { width: 640, height: 360, inset: 0, whole: true, danger: true },
  { width: 568, height: 320, inset: 0, whole: true, danger: false },
];
const label = (size) => `${size.width}x${size.height} inset ${size.inset}`;

/** Resizes the page, with the insets, and lets the shell's trackers write the HUD's height. */
async function stage(page, { width, height, inset }) {
  await page.evaluate((px) => {
    const edges = { top: 0, right: px, bottom: px === 0 ? 0 : 21, left: px };
    for (const [edge, value] of Object.entries(edges)) {
      document.documentElement.style.setProperty(`--safe-area-inset-${edge}`, `${value}px`);
    }
  }, inset);
  await page.setViewportSize({ width, height });
  await page.evaluate(() => window.__stepFrames(2));
  await page.waitForFunction(() => {
    const shell = document.querySelector('.wreck-shell');
    const hud = document.querySelector('.wreck-hud');
    const notice = document.querySelector('[data-persistence-notice]');
    const height = getComputedStyle(notice).position !== 'absolute'
      ? notice.offsetTop + notice.offsetHeight - hud.offsetTop
      : hud.offsetHeight;
    return getComputedStyle(shell).getPropertyValue('--wreck-hud-height').trim() === `${height}px`;
  }, undefined, { polling: 50 });
}

/** One key, and the frames it takes to show. */
async function press(page, key) {
  await page.keyboard.press(key);
  await page.evaluate(() => window.__stepFrames(3));
}

/**
 * What is wrong with the dive screen as it stands: the page scrolling, a
 * control under 44 px, outside the insets or not topmost at its centre (the
 * warning's bar hit-tested as if it took taps, so a control under it fails),
 * a control or block (HUD, gas page, instructor panel, notice, hints, chip)
 * nearer than 8 px to another, and NDL or depth not shown and topmost.
 */
function problems() {
  const out = [];
  const root = document.documentElement;
  const shown = (element) => element !== null && element.getClientRects().length > 0;
  if (root.scrollHeight > window.innerHeight || root.scrollWidth > window.innerWidth) {
    out.push(`the page scrolls: ${root.scrollWidth}x${root.scrollHeight} in ${window.innerWidth}x${window.innerHeight}`);
  }
  const inset = (edge) => parseFloat(getComputedStyle(root).getPropertyValue(`--safe-area-inset-${edge}`)) || 0;
  const screen = {
    left: inset('left'), right: window.innerWidth - inset('right'),
    top: inset('top'), bottom: window.innerHeight - inset('bottom'),
  };
  const warning = document.querySelector('.wreck-warning');
  const hit = warning !== null && shown(warning) ? warning : null;
  if (hit !== null) hit.style.pointerEvents = 'auto';
  const items = [];
  try {
    for (const control of document.querySelectorAll('.wreck-shell button')) {
      if (!shown(control)) continue;
      const name = control.getAttribute('aria-label') ?? control.dataset.control ?? control.textContent;
      const r = control.getBoundingClientRect();
      if (r.width < 43.99 || r.height < 43.99) out.push(`${name} is ${Math.round(r.width)}x${Math.round(r.height)}`);
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!control.contains(at)) out.push(`${name} is under ${at?.className ?? 'nothing'}`);
      items.push({ name, r });
    }
  } finally {
    if (hit !== null) hit.style.pointerEvents = '';
  }
  const blocks = {
    hud: '.wreck-hud',
    gasInfo: '[data-gas-info]',
    instructor: '.instructor-panel',
    notice: '[data-persistence-notice]',
    hint: '[data-onboarding-hint]',
    keys: '.controls-hint',
    chip: '.status-chip',
  };
  for (const [name, selector] of Object.entries(blocks)) {
    const element = document.querySelector(selector);
    if (!shown(element)) continue;
    const r = element.getBoundingClientRect();
    // Visually hidden (1 px) or empty, as a status region that stays announced.
    if (r.width <= 1 || r.height <= 1) continue;
    items.push({ name, r });
  }
  for (const { name, r } of items) {
    if (r.left < screen.left - 0.5 || r.right > screen.right + 0.5 || r.top < screen.top - 0.5 || r.bottom > screen.bottom + 0.5) {
      out.push(`${name} is outside the screen's insets`);
    }
  }
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i].r;
      const b = items[j].r;
      const apart = Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom);
      if (apart < 7.9) out.push(`${items[i].name} and ${items[j].name} are ${Math.round(apart)} px apart`);
    }
  }
  for (const metric of ['depth', 'ndl']) {
    const row = document.querySelector(`.wreck-hud [data-hud-metric="${metric}"]`);
    if (!shown(row)) {
      out.push(`${metric} is not shown`);
      continue;
    }
    const r = row.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!row.contains(at) || r.top < 0 || r.bottom > window.innerHeight) out.push(`${metric} is not topmost in view`);
  }
  // A warning's bar ends above the HUD, and covers no row of it.
  if (hit !== null) {
    const bar = hit.getBoundingClientRect();
    const hud = document.querySelector('.wreck-hud').getBoundingClientRect();
    if (bar.bottom > hud.top) out.push(`the warning's bar ends ${Math.round(bar.bottom - hud.top)} px into the HUD`);
    if (bar.left < 0 || bar.right > window.innerWidth) out.push("the warning's bar runs out of the screen");
    if (hit.scrollWidth > hit.clientWidth) out.push("the warning's text overflows its bar");
  }
  return out;
}

/** The HUD's rows on screen, by name. */
const rowsShown = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.wreck-hud > div')]
      .filter((row) => row.getClientRects().length > 0)
      .map((row) => row.dataset.hudMetric));

/** The controls on screen, by name, sorted. */
const controlsShown = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.wreck-shell button')]
      .filter((button) => button.getClientRects().length > 0)
      .map((button) => button.dataset.control ?? button.getAttribute('aria-label'))
      .sort());

/**
 * Whether the open page shows all its content, and what room it has. Each
 * measurement is noted on the test and printed, so a CI run on Linux's
 * DejaVu fonts gives the margins a PR quotes (docs/decisions.md, layout
 * rule 8), not only win32's.
 */
const pageFit = async (page, at) => {
  const fit = await page.evaluate(() => {
    const panel = document.querySelector('[data-gas-info]');
    return { client: panel.clientHeight, scroll: panel.scrollHeight };
  });
  const note = `${at}: ${fit.scroll} px of content in ${fit.client} px`;
  test.info().annotations.push({ type: 'page-fit', description: note });
  console.log(`page-fit [${test.info().project.name}] ${note}`);
  return fit;
};

const LOOP_ROWS = ['setpoint', 'loopPo2', 'scrubber'];
const CYLINDER_ROWS = ['oxygenCylinder', 'diluentCylinder', 'cylinder'];
const SAFETY_STOP_DE = 'Sicherheitsstopp: 3–5 min zwischen 2,4–8,3m halten, F = Zeitraffer';

test.describe('in German on a rebreather at a paused safety stop', () => {
  test.use({ locale: 'de-DE', hasTouch: true, isMobile: true });

  test('with the longest hint, with the loop page open and with the instructor panel open, the dive fits the screen at every short landscape size', async ({ page }) => {
    test.setTimeout(180_000);
    await resume(page, 'ccr', { hint: true });
    await expect(page.locator('[data-onboarding-hint]')).toHaveText(SAFETY_STOP_DE);
    // What the dive shows upright is what it shows sideways: legacy hides no
    // control for an information page.
    await stage(page, { width: 390, height: 844, inset: 0 });
    const upright = await controlsShown(page);
    expect(upright).toEqual(expect.arrayContaining(['left', 'right', 'ascend', 'descend']));
    const uprightRows = await rowsShown(page);

    const failures = [];
    for (const size of SIZES) {
      await stage(page, size);
      const at = label(size);
      // The hint stands in the room under the HUD, wholly in view; at the
      // smallest height a rebreather's cylinder rows give it the room, and
      // nothing else leaves.
      failures.push(...(await page.evaluate(problems)).map((p) => `${at}, hint: ${p}`));
      const hint = await page.locator('[data-onboarding-hint]').boundingBox();
      if (hint === null || hint.width <= 1) failures.push(`${at}: the hint is not drawn`);
      const withHint = await rowsShown(page);
      const hidden = uprightRows.filter((row) => !withHint.includes(row));
      if (size.height > 340 && hidden.length > 0) failures.push(`${at}: the hint hides ${hidden}`);
      if (hidden.some((row) => !CYLINDER_ROWS.includes(row))) failures.push(`${at}: the hint hides ${hidden}`);
      if (JSON.stringify(await controlsShown(page)) !== JSON.stringify(upright)) failures.push(`${at}: a control is missing`);

      // The loop page: the hint is not drawn under it (it is not over a page
      // in legacy), the cylinder rows give it room, the loop rows stay.
      await press(page, 'i');
      failures.push(...(await page.evaluate(problems)).map((p) => `${at}, page: ${p}`));
      const withPage = await rowsShown(page);
      for (const row of LOOP_ROWS) if (!withPage.includes(row)) failures.push(`${at}: the page hides ${row}`);
      for (const row of uprightRows.filter((r) => !withPage.includes(r))) {
        if (!CYLINDER_ROWS.includes(row)) failures.push(`${at}: the page hides ${row}`);
      }
      if (JSON.stringify(await controlsShown(page)) !== JSON.stringify(upright)) failures.push(`${at}, page: a control is missing`);
      const fit = await pageFit(page, `${at}, loop page`);
      if (size.whole && fit.scroll > fit.client) failures.push(`${at}: the loop page scrolls, ${fit.client} of ${fit.scroll} px`);
      if (fit.client < 40) failures.push(`${at}: the loop page has ${fit.client} px`);
      // From 380 px of height down the page's heading is not drawn to make
      // the room, and still names the region for assistive technology.
      const heading = await page.locator('.gas-info-heading').boundingBox();
      if ((heading !== null && heading.width > 1) !== (size.height > 380)) failures.push(`${at}: the page's heading is ${heading?.width} px wide`);
      await expect(page.getByRole('region', { name: /Gas information · Rebreather/ })).toHaveCount(1);
      await press(page, 'i');

      // Learn's panel stands in the same room; it scrolls in what is left.
      await press(page, 'l');
      failures.push(...(await page.evaluate(problems)).map((p) => `${at}, instructor panel: ${p}`));
      const panel = await page.locator('.instructor-panel').boundingBox();
      if (panel === null || panel.height < 40) failures.push(`${at}: the instructor panel has no room`);
      await press(page, 'l');
      // And everything is back as they close.
      await stage(page, size);
      if ((await rowsShown(page)).join() !== withHint.join()) failures.push(`${at}: the rows are not back as the panel closes`);
    }
    expect(failures).toEqual([]);
  });

  test('with its O2 cylinder low, every row stays, and the page, the controls and the hint (where drawn) still stand 8 px apart', async ({ page }) => {
    test.setTimeout(180_000);
    await resume(page, 'ccr', { hint: true, edit: (state) => { state.ccr.oxygenCylinderPressureBar = 25; } });
    await expect(page.locator('[data-onboarding-hint]')).toHaveText(SAFETY_STOP_DE);
    await expect(page.locator('.wreck-hud [data-hud-metric="oxygenCylinder"]')).toHaveAttribute('data-danger', '');
    await stage(page, { width: 390, height: 844, inset: 0 });
    const all = await rowsShown(page);
    expect(all).toEqual(expect.arrayContaining([...LOOP_ROWS, ...CYLINDER_ROWS]));

    const failures = [];
    for (const size of SIZES) {
      await stage(page, size);
      const at = label(size);
      // No row is hidden for a hint or a page while a row is in danger.
      const rows = await rowsShown(page);
      const missing = all.filter((row) => !rows.includes(row) && row !== 'zone');
      if (missing.length > 0) failures.push(`${at}: ${missing} hidden under a danger row`);
      failures.push(...(await page.evaluate(problems)).map((p) => `${at}, hint: ${p}`));
      // Where there is no room the hint is not drawn, and stays announced.
      await expect(page.locator('[data-onboarding-hint]')).toHaveText(SAFETY_STOP_DE);
      const hint = await page.locator('[data-onboarding-hint]').boundingBox();
      if (size.height > 340 && (hint === null || hint.width <= 1)) failures.push(`${at}: the hint is not drawn`);

      await press(page, 'i');
      failures.push(...(await page.evaluate(problems)).map((p) => `${at}, page: ${p}`));
      const withPage = await rowsShown(page);
      const hiddenByPage = rows.filter((row) => !withPage.includes(row));
      if (hiddenByPage.length > 0) failures.push(`${at}: the page hides ${hiddenByPage} under a danger row`);
      const fit = await pageFit(page, `${at}, loop page, danger row`);
      if (size.danger && fit.scroll > fit.client) failures.push(`${at}: the loop page scrolls under a danger row, ${fit.client} of ${fit.scroll} px`);
      if (fit.client < 40) failures.push(`${at}: the loop page has ${fit.client} px`);
      await press(page, 'i');
    }
    expect(failures).toEqual([]);
  });

  test('a warning stands in the topbar row, over no control and no HUD row, for every alert text', async ({ page }) => {
    test.setTimeout(180_000);
    // A rebreather's O2 cylinder low: the dive's own warning, whose text is replaced below.
    await resume(page, 'ccr', {
      stopRow: false,
      edit: (state) => { state.ccr.oxygenCylinderPressureBar = 25; },
    });
    await expect(page.getByRole('alert')).not.toBeEmpty({ timeout: 15_000 });
    const texts = [
      'Narcosis',
      'Low gas pressure — begin a controlled exit',
      'Scrubber failed — simulated CO₂ buildup, bail out',
      'Simulated dive failure — return to the surface',
    ];
    const failures = [];
    for (const size of SIZES) {
      await stage(page, size);
      for (const text of texts) {
        await page.evaluate((words) => { document.querySelector('.wreck-warning').textContent = words; }, text);
        failures.push(...(await page.evaluate(problems)).map((p) => `${label(size)}, "${text}": ${p}`));
      }
    }
    expect(failures).toEqual([]);
  });
});

test.describe('in German on a technical dive with six cylinders', () => {
  test.use({ locale: 'de-DE', hasTouch: true, isMobile: true });

  test('every page fits whole beside the dock and the pad, with the cylinder buttons, at the main sizes', async ({ page }) => {
    test.setTimeout(180_000);
    await resume(page, 'tec');
    const failures = [];
    for (const size of SIZES) {
      await stage(page, size);
      const at = label(size);
      failures.push(...(await page.evaluate(problems)).map((p) => `${at}, closed: ${p}`));
      for (let step = 1; step <= 4; step += 1) {
        await press(page, 'i');
        failures.push(...(await page.evaluate(problems)).map((p) => `${at}, page ${step}: ${p}`));
        const fit = await pageFit(page, `${at}, page ${step}`);
        if (size.whole && fit.scroll > fit.client) failures.push(`${at}: page ${step} scrolls, ${fit.client} of ${fit.scroll} px`);
        if (fit.client < 40) failures.push(`${at}: page ${step} has ${fit.client} px`);
      }
      await press(page, 'i');
    }
    expect(failures).toEqual([]);
  });
});

/** The not-saving notice (#282): every write refused, and the next autosave says so. */
async function refuseSaves(page) {
  await page.evaluate(() => {
    Storage.prototype.setItem = function refuse() {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
  });
  // The autosave's 3 s, on frames stepped by hand.
  await expect.poll(async () => {
    await page.evaluate(() => window.__stepFrames(60));
    return page.locator('[data-persistence-notice]').textContent();
  }, { timeout: 30_000 }).not.toBe('');
}

test.describe('in German on a rebreather held at a decompression stop under the wreck overhead', () => {
  test.use({ locale: 'de-DE', hasTouch: true, isMobile: true });

  /** Resumed on the vehicle deck's floor, as tests/in-dive-controls.spec.js DECO_STOPS.onTheFloor, O2 low. */
  const underTheDeck = (state, session) => {
    state.depthM = 38.7;
    state.maxDepthM = 40;
    state.tissues.nitrogenBar = state.tissues.nitrogenBar.map(() => 5);
    state.bcdGasSurfaceLiters = 2;
    state.ccr.oxygenCylinderPressureBar = 25;
    // Held at a deco stop, not counting a safety stop (a save holds no countdown past 11 m).
    state.safetyStop = { needed: true, countdownStarted: false, remainingS: 0, paused: false, complete: false };
    session.routePositionM = 50;
  };

  test('with every row, the rule of thirds row too, the HUD stands 8 px from the pad, and the page and the panel keep 40 px', async ({ page }) => {
    test.setTimeout(180_000);
    await resume(page, 'ccr', { stopRow: false, edit: underTheDeck });
    await expect(page.locator('.wreck-hud [data-hud-metric="thirds"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.wreck-hud [data-hud-metric="safetyStop"]')).toBeVisible();
    await expect(page.locator('.wreck-hud [data-hud-metric="oxygenCylinder"]')).toHaveAttribute('data-danger', '');
    const failures = [];
    for (const size of SIZES) {
      await stage(page, size);
      const at = label(size);
      failures.push(...(await page.evaluate(problems)).map((p) => `${at}: ${p}`));
      await press(page, 'i');
      failures.push(...(await page.evaluate(problems)).map((p) => `${at}, page: ${p}`));
      const fit = await pageFit(page, `${at}, loop page under the overhead, danger row`);
      if (fit.client < 40) failures.push(`${at}: the loop page has ${fit.client} px`);
      await press(page, 'i');
      await press(page, 'l');
      failures.push(...(await page.evaluate(problems)).map((p) => `${at}, instructor panel: ${p}`));
      const panel = await page.locator('.instructor-panel').boundingBox();
      if (panel === null || panel.height < 40) failures.push(`${at}: the instructor panel has ${panel?.height} px`);
      await press(page, 'l');
    }
    expect(failures).toEqual([]);
  });
});

test.describe('in German on a rebreather at a safety stop with the hint showing', () => {
  test.use({ locale: 'de-DE', hasTouch: true, isMobile: true });

  test('the hint stands 8 px from the pad while the not-saving notice shows', async ({ page }) => {
    test.setTimeout(180_000);
    await resume(page, 'ccr', { hint: true });
    await refuseSaves(page);
    const failures = [];
    for (const size of SIZES) {
      await stage(page, size);
      failures.push(...(await page.evaluate(problems)).map((p) => `${label(size)}: ${p}`));
    }
    expect(failures).toEqual([]);
  });

  for (const mode of ['rec', 'tec', 'ccr']) {
    test(`the hint stands 8 px from fast-forward while the stop counts, ${mode}`, async ({ page }) => {
      test.setTimeout(180_000);
      await resume(page, mode, {
        hint: true,
        stopRow: false,
        edit: (state) => {
          // In the stop's band, 6 m, neutral there: the countdown runs.
          const pressureBar = 1 + 6 / 10;
          state.depthM = 6;
          state.bcdGasSurfaceLiters = (7 + 2 - 3 - 5 * Math.pow(1 / pressureBar, 0.7)) * pressureBar;
          state.safetyStop.paused = false;
        },
      });
      await expect(page.locator('[data-fast-forward]')).toBeVisible();
      const failures = [];
      for (const size of SIZES) {
        await stage(page, size);
        failures.push(...(await page.evaluate(problems)).map((p) => `${label(size)}: ${p}`));
      }
      expect(failures).toEqual([]);
    });
  }
});

// The key line is legacy's on a device that is not a touch device, at any
// size (src/renderer.js drawSurface): a desktop window of this height keeps
// it, in the dock, 8 px from everything the dive draws.
test.describe('on a desktop window under 600 px tall', () => {
  for (const [width, height] of [[1280, 580], [1093, 497], [844, 390]]) {
    test(`${width}x${height} draws the key line and meets nothing`, async ({ page }) => {
      test.setTimeout(120_000);
      await resume(page, 'ccr');
      await stage(page, { width, height, inset: 0 });
      const keys = page.locator('.controls-hint');
      await expect(keys).toBeVisible();
      await expect(keys).toContainText('W/↑');
      // Above 500 px the layout is the desktop's, which scrolls under 608 px (as on main).
      const found = async () => (await page.evaluate(problems)).filter((p) => height <= 500 || !p.startsWith('the page scrolls'));
      expect(await found()).toEqual([]);
      await press(page, 'i');
      expect(await found()).toEqual([]);
      const fit = await pageFit(page, `${width}x${height} fine pointer, loop page`);
      expect(fit.client).toBeGreaterThanOrEqual(40);
    });
  }
});
