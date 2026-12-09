const { expect, test } = require('./helpers/pinned-seed.cjs');
const { textZoom } = require('./helpers/text-zoom.cjs');
const { check } = require('./helpers/text-scaling-checks.cjs');
const { descendTo } = require('./helpers/start-dive.cjs');

// Large text on the screens around the dive (#365, part of #169): the
// post-dive screen with its debriefing, profile chart and violations, the
// game-over screen, the help overlay and the unavailable site's panel hold
// 100–150 % (owner, 2026-12-08) to the checks tests/text-scaling.spec.js
// holds the gate and the setup to: no sideways scroll, no cut or ellipsised
// text, 44 px targets 8 px apart, and the primary action reachable. The dive
// HUD holds 100–130 % (tests/hud-text-scaling.spec.js).
//
// The ended dives are saves, made once per worker from a dive that has begun
// and edited into its end, as tests/post-dive.spec.js and
// tests/game-over.spec.js make theirs, and resumed in each case.

const SAVE_KEY = 'diving-simulator.save-game';
const LOCALES = ['en-GB', 'de-DE'];
const ZOOMS = [
  { model: 'text', scale: 1 },
  { model: 'text', scale: 1.3 },
  { model: 'text', scale: 1.5 },
  { model: 'root', scale: 1.3 },
  { model: 'root', scale: 1.5 },
];
// The small phones, where a line has the least room, at 150 % in both models.
const SMALL_ZOOMS = [ZOOMS[2], ZOOMS[4]];
const VIEWPORTS = [
  { name: 'portrait 390x844', width: 390, height: 844, zooms: ZOOMS },
  { name: 'landscape 844x390', width: 844, height: 390, zooms: ZOOMS },
  { name: 'phone 360x640', width: 360, height: 640, zooms: SMALL_ZOOMS },
  { name: 'phone 320x568', width: 320, height: 568, zooms: SMALL_ZOOMS },
];

/** The save of a dive that has begun: the codec refuses gas drawn at the surface (#199). */
async function beganDiveSave(page, configure) {
  await page.goto('/dist/');
  await page.evaluate((key) => window.localStorage.removeItem(key), SAVE_KEY);
  await page.reload();
  await page.locator('[data-accept-safety], .setup-screen').first().waitFor();
  if (await page.locator('[data-accept-safety]').count()) await page.locator('[data-accept-safety]').click();
  await page.locator('.setup-screen').waitFor();
  if (configure) await configure(page);
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await descendTo(page, 1);
  const handle = await page.waitForFunction((key) => {
    const raw = window.localStorage.getItem(key);
    const parsed = raw === null ? null : JSON.parse(raw);
    return parsed !== null && parsed.state.elapsedTimeS > 0 ? parsed : null;
  }, SAVE_KEY);
  return handle.jsonValue();
}

/**
 * Ended at the surface, as tests/post-dive.spec.js's completeAtSurface: 18 m
 * for 25.5 minutes, a fast ascent and the safety stop skipped, so the
 * debriefing, the chart's markers and the violations list all have entries.
 */
function completeAtSurface(state) {
  const end = 1530;
  const profile = [];
  for (let t = 0; t <= end; t += 2) {
    const depth = t < 120 ? (18 * t) / 120 : t < end - 150 ? 18 : Math.max(0, (18 * (end - t)) / 150);
    profile.push({ elapsedTimeS: t, depthM: Math.min(18, depth), ceilingM: 0 });
  }
  Object.assign(state, {
    elapsedTimeS: end,
    depthM: 0.1,
    maxDepthM: 18,
    verticalVelocityMpm: 0,
    completed: true,
    thirds: { startingGasL: 0, turnWarned: false, reserveHit: false },
    safetyStop: { needed: true, countdownStarted: true, remainingS: 150, paused: true, complete: false },
  });
  Object.assign(state.log, {
    entries: [
      { kind: 'fast-ascent', elapsedTimeS: end - 90, value: 14.2 },
      { kind: 'safety-stop-skipped', elapsedTimeS: end, value: 0 },
    ],
    ascentRateMpm: 0,
    fastAscentS: 0,
    fastAscentPeakMpm: 0,
    fastAscentLatched: false,
    ceilingViolationS: 0,
    ceilingViolationLatched: false,
    depthTimeMS: 16 * (end - 60),
    submergedS: end - 60,
    profile,
    profileTimerS: 0,
    lastCeilingM: 0,
  });
}

/** A rebreather dive ended on bailout, with a deco ceiling on its chart. */
function completeOnBailout(state) {
  completeAtSurface(state);
  for (const sample of state.log.profile) {
    if (sample.elapsedTimeS > 400 && sample.elapsedTimeS < 600) sample.ceilingM = 2;
  }
  Object.assign(state.ccr, {
    oxygenCylinderPressureBar: state.ccr.oxygenCylinderStartPressureBar - 40,
    diluentCylinderPressureBar: state.ccr.diluentCylinderStartPressureBar - 25,
    scrubberRemainingS: state.ccr.scrubberTotalS - 1500,
    onBailout: true,
  });
  state.events.push({ type: 'bailout', elapsedTimeS: 1230 });
}

/**
 * Failed with `reason`, in a state that failure could have ended, as
 * tests/game-over.spec.js's: the save's codec refuses any other.
 */
function failWith(reason) {
  return (state) => {
    if (reason === 'decompression-sickness') {
      state.elapsedTimeS = Math.max(state.elapsedTimeS, 60);
      state.failure.dcsViolationS = 60;
      state.tissues.nitrogenBar = state.tissues.nitrogenBar.map(() => 4);
      state.tissues.heliumBar = state.tissues.heliumBar.map(() => 0);
    } else if (reason === 'nitrogen-narcosis') {
      state.elapsedTimeS = Math.max(state.elapsedTimeS, 30);
      state.narcosisIndex = 0.96;
      state.failure.narcosisKoS = 30;
    }
    state.failure.reason = reason;
    state.events.push({ type: 'failure', elapsedTimeS: state.elapsedTimeS, failureReason: reason });
  };
}

const configureCcr = async (page) => {
  await page.locator('[data-setup-group=mode] [data-setup-option=ccr]').check();
};

/** The ended dives each case resumes, by the screen they end on. */
let endings;

test.beforeAll(async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
  const page = await context.newPage();
  const open = await beganDiveSave(page);
  const ccr = await beganDiveSave(page, configureCcr);
  await context.close();
  const edited = (save, edit) => {
    const copy = structuredClone(save);
    edit(copy.state);
    return JSON.stringify(copy);
  };
  endings = [
    { label: 'post-dive, open circuit', save: edited(open, completeAtSurface), screen: '[data-post-dive]', primary: '[data-dive-again]', help: true },
    { label: 'post-dive, rebreather on bailout', save: edited(ccr, completeOnBailout), screen: '[data-post-dive]', primary: '[data-dive-again]' },
    // The cause with five prevention tips and the one with six and the longest label.
    { label: 'game over, decompression sickness', save: edited(open, failWith('decompression-sickness')), screen: '[data-game-over]', primary: '[data-retry]' },
    { label: 'game over, nitrogen narcosis', save: edited(open, failWith('nitrogen-narcosis')), screen: '[data-game-over]', primary: '[data-retry]' },
  ];
});

for (const locale of LOCALES) {
  for (const viewport of VIEWPORTS) {
    for (const { model, scale } of viewport.zooms) {
      test.describe(`result text scaling ${locale} ${viewport.name} ${model} ${Math.round(scale * 100)} %`, () => {
        test.use({ locale, viewport: { width: viewport.width, height: viewport.height } });

        test('the post-dive, game-over, help and unavailable-site screens reflow', async ({ page }) => {
          await textZoom(page, scale, { model });
          const problems = [];
          const margins = {};
          const checks = { margins, overlap: true };
          await page.goto('/dist/');
          await page.locator('[data-accept-safety]').click();
          await page.locator('.setup-screen').waitFor();

          await page.locator('[data-setup-group=site] [data-setup-option=cave]').check();
          await page.locator('[data-start-dive]').click();
          await page.locator('[data-unavailable-site]').waitFor();
          await check(page, problems, 'unavailable site', '[data-unavailable-site]', '[data-back-to-setup]', checks);
          await page.locator('[data-back-to-setup]').click();
          await page.locator('.setup-screen').waitFor();

          for (const ending of endings) {
            await page.goto('/dist/');
            await page.locator('.setup-screen').waitFor();
            await page.evaluate(([key, value]) => window.localStorage.setItem(key, value), [SAVE_KEY, ending.save]);
            await page.reload();
            await page.locator('[data-resume-continue]').click();
            await page.locator(ending.screen).waitFor();
            await check(page, problems, ending.label, ending.screen, ending.primary, checks);
            if (ending.help) {
              await page.locator('[data-help-open]').click();
              await expect(page.locator('[data-help-overlay]')).toHaveJSProperty('open', true);
              await check(page, problems, `help over the ${ending.label}`, '[data-help-overlay]', '[data-help-close]', checks);
              await page.locator('[data-help-close]').click();
            }
          }

          // The help with the most rows: a rebreather's, at the surface,
          // with the dive's section after the surface's and the hints' opt-out.
          await page.goto('/dist/');
          await page.locator('.setup-screen').waitFor();
          await configureCcr(page);
          await page.locator('[data-start-dive]').click();
          await page.locator('[data-renderer=pixi] canvas').waitFor();
          await page.keyboard.press('h');
          await expect(page.locator('[data-help-overlay]')).toHaveJSProperty('open', true);
          await check(page, problems, 'help at a rebreather\'s surface', '[data-help-overlay]', '[data-help-close]', checks);

          // Rule 8: the closest case of each limit, for the PR's margins.
          const closest = Object.entries(margins)
            .map(([key, { value, where }]) => `${key} ${value.toFixed(2)} (${where})`).join('; ');
          test.info().annotations.push({ type: 'margins', description: closest });
          console.log(`[margins] ${locale} ${viewport.name} ${model} ${Math.round(scale * 100)} %: ${closest}`);

          expect(problems, problems.join('\n')).toEqual([]);
        });
      });
    }
  }
}
