const { expect, test } = require('./helpers/pinned-seed.cjs');
const { acceptSafetyGate, openWithClearedStorage, resumeSavedDiveAndWaitForCanvas } = require('./helpers/start-dive.cjs');
// TEMPORARY (#341 diagnostics, removed before merge).
const { PROBE_WEBGL } = require('./helpers/webgl-probe.cjs');

// Narcosis on the view (#220): the tunnel vision above index 0.15 and the
// wobble above 0.25, neither below, the wobble not under
// prefers-reduced-motion, and the frame time with every effect on no worse
// than without. Each dive resumes from its own first save, moved to 20 m
// five minutes in, neutral there, at the index under test, with its frames
// stepped by hand as scripts/pixi-visual-check.mjs steps them.

const SAVE_KEY = 'diving-simulator.save-game';
// The shell's chrome, hidden so a frame holds only the renderer's output.
const HIDE_CHROME = '.wreck-shell > :not([data-wreck-viewport]) { visibility: hidden !important; }';

const PIN_FRAMES = () => {
  const realNow = performance.now.bind(performance);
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
  // One frame's real time, the GPU's work included: finish() waits for it.
  window.__timeFrames = (frames) => {
    const canvas = document.querySelector('[data-wreck-viewport] canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    const times = [];
    for (let i = 0; i < frames; i += 1) {
      const start = realNow();
      window.__stepFrames(1);
      gl.finish();
      times.push(realNow() - start);
    }
    return times;
  };
};

/** The surface save of a fresh dive, on the platform's clock. */
async function firstSave(page) {
  await openWithClearedStorage(page);
  await acceptSafetyGate(page);
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  const handle = await page.waitForFunction((key) => {
    const raw = window.localStorage.getItem(key);
    return raw === null ? null : JSON.parse(raw);
  }, SAVE_KEY);
  return handle.jsonValue();
}

const pinned = new WeakSet();

/** Resumes `saved` at `narcosisIndex` on `page`, its frames pinned. */
async function resumeAt(page, saved, narcosisIndex) {
  if (!pinned.has(page)) {
    pinned.add(page);
    await page.addInitScript(PIN_FRAMES);
  }
  const state = {
    ...saved.state,
    elapsedTimeS: 300,
    depthM: 20,
    maxDepthM: 20,
    verticalVelocityMpm: 0,
    bcdGasSurfaceLiters: 11.05,
    narcosisIndex,
  };
  await page.goto('/dist/');
  await page.evaluate(([key, value]) => window.localStorage.setItem(key, value), [SAVE_KEY, JSON.stringify({ ...saved, state })]);
  // Read as the page opens, on the setup screen without the gate (#305).
  await page.reload();
  // Start begins a new dive since #191; the save is resumed from the banner.
  await resumeSavedDiveAndWaitForCanvas(page);
}

/**
 * What the scene draws with: 'webgl', or what the canvas holds instead
 * ('2d' where Pixi fell back to its canvas renderer, 'none').
 */
const sceneContext = (page) =>
  page.evaluate(() => {
    const canvas = document.querySelector('[data-wreck-viewport] canvas');
    if ((canvas.getContext('webgl2') ?? canvas.getContext('webgl')) !== null) return 'webgl';
    return canvas.getContext('2d') !== null ? '2d' : 'none';
  });

/**
 * Resumes as resumeAt does, on WebGL, in a page of its own: the frame times
 * are WebGL's. Firefox on the CI runner draws with Mesa's llvmpipe and came
 * up with no WebGL context on one of two pages (#333), and since the save is
 * read as the page opens (#305), loaded twice in a row on the same page, the
 * second time too (#341). A page that misses is closed, which lets its
 * contexts go, the miss is noted on the test, and the dive is resumed in a
 * new page, up to three; a third miss fails with its cause named.
 */
async function resumeOnWebGl(browserContext, saved, narcosisIndex, testInfo) {
  let drawsWith = 'none';
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const page = await browserContext.newPage();
    await resumeAt(page, saved, narcosisIndex);
    drawsWith = await sceneContext(page);
    if (drawsWith === 'webgl') return page;
    // TEMPORARY (#341 diagnostics): why this page has no WebGL.
    const probe = await page.evaluate(PROBE_WEBGL);
    console.log(`[i341] miss at index ${narcosisIndex}, page ${attempt}: ${drawsWith}, probe ${JSON.stringify(probe)}`);
    testInfo.annotations.push({ type: 'narcosis-no-webgl', description: `index ${narcosisIndex}, page ${attempt}: ${drawsWith}, probe ${JSON.stringify(probe)}` });
    await page.close();
  }
  expect(drawsWith, `the scene at index ${narcosisIndex} draws with WebGL (#333, #341)`).toBe('webgl');
  return null;
}

async function frameAt(page, saved, narcosisIndex) {
  await resumeAt(page, saved, narcosisIndex);
  await page.evaluate(() => window.__stepFrames(30));
  return page.locator('[data-wreck-viewport]').screenshot({ style: HIDE_CHROME });
}

test('the view darkens above index 0.15 and wobbles above 0.25, and only then', async ({ page }) => {
  // Eight dives started, each a page load: the suite's load took one past
  // 60 s.
  test.setTimeout(150000);
  const saved = await firstSave(page);
  const sober = await frameAt(page, saved, 0);
  expect((await frameAt(page, saved, 0)).equals(sober), 'the same dive renders the same frame').toBe(true);
  expect((await frameAt(page, saved, 0.14)).equals(sober), 'nothing below 0.15').toBe(true);

  // Under reduced motion the view does not wobble, so a frame that differs
  // with it from one without it wobbles.
  const wobbles = async (index) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const still = await frameAt(page, saved, index);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const moving = await frameAt(page, saved, index);
    return { still, moving, wobbled: !moving.equals(still) };
  };
  const tunnel = await wobbles(0.24);
  expect(tunnel.still.equals(sober), 'the edges darken above 0.15').toBe(false);
  expect(tunnel.wobbled, 'no wobble at 0.24').toBe(false);
  expect((await wobbles(0.4)).wobbled, 'a wobble at 0.4').toBe(true);
});

// The vignette is a whole-screen blend, so its cost is measured at named
// backing resolutions (docs/decisions.md): a desktop view at DPR 1 and at
// DPR 2, the renderer's resolution cap, and a phone at DPR 2: the phone is
// the project's reference phone and the desktop near its 1280x800 one
// (scripts/screenshots.mjs). The renderer caps the resolution, not the
// viewport, so a larger window at DPR 2 draws more.
const FRAME_TIME_VIEWS = [
  { name: '1280x720 at DPR 1', viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 },
  { name: '1280x720 at DPR 2', viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 },
  { name: '390x844 at DPR 2', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 },
];

for (const view of FRAME_TIME_VIEWS) {
  test.describe(view.name, () => {
    test.use({ viewport: view.viewport, deviceScaleFactor: view.deviceScaleFactor });
    test('a frame with every narcosis effect on takes no longer than one without', async ({ page, context }, testInfo) => {
      // Two pages and 330 frames each, every one finished on SwiftShader's CPU
      // rasteriser. Under the full suite's load its long frames dominate:
      // 390x844 at DPR 2 ran past 120 s, and 1280x720 at DPR 2 (a 2428x1308
      // backing) past 240 s.
      test.setTimeout(600000);
      const saved = await firstSave(page);
      // The surface dive's page goes, and its WebGL context with it (#341).
      await page.close();
      // Index 0.94 and 0 on two pages, the same dive otherwise, both holding a
      // fin key and the vent, so the swallowed inputs and the drift draw too.
      // The index eases toward 20 m's, still above 0.45 at the last frame, so all
      // four effects stay on.
      const narcosed = await resumeOnWebGl(context, saved, 0.94, testInfo);
      const sober = await resumeOnWebGl(context, saved, 0, testInfo);
      // The backing resolution the frames are drawn at, as measured.
      const backing = await narcosed.locator('[data-renderer=pixi] canvas').evaluate((canvas) => ({
        devicePixelRatio: window.devicePixelRatio,
        width: canvas.width,
        height: canvas.height,
      }));
      expect(backing.devicePixelRatio).toBe(view.deviceScaleFactor);
      for (const each of [narcosed, sober]) {
        await each.keyboard.down('ArrowRight');
        await each.keyboard.down('ArrowDown');
        await each.evaluate(() => window.__timeFrames(30));
      }
      // Interleaved in short runs, so that a load on the machine falls on both
      // alike.
      const times = { narcosed: [], sober: [] };
      for (let round = 0; round < 30; round += 1) {
        times.narcosed.push(...(await narcosed.evaluate(() => window.__timeFrames(10))));
        times.sober.push(...(await sober.evaluate(() => window.__timeFrames(10))));
      }
      // docs/decisions.md, Performance evidence, summarised as src/diagnostics.js
      // summarize() does: a percentile is the ceil(q * n)th sample, and a frame
      // over the 16.67 ms budget counts its excess.
      const BUDGET_MS = 16.67;
      const stats = (samples) => {
        const sorted = [...samples].sort((a, b) => a - b);
        const at = (q) => +sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)].toFixed(3);
        const long = sorted.filter((ms) => ms > BUDGET_MS);
        return {
          sampleCount: sorted.length,
          minMs: at(0),
          medianMs: at(0.5),
          p95Ms: at(0.95),
          p99Ms: at(0.99),
          maxMs: at(1),
          longFrameCount: long.length,
          totalTimeAboveBudgetMsPer1000: +((long.reduce((sum, ms) => sum + ms - BUDGET_MS, 0) * 1000) / sorted.length).toFixed(3),
        };
      };
      const result = { view: view.name, backing, narcosed: stats(times.narcosed), sober: stats(times.sober) };
      testInfo.annotations.push({ type: 'narcosis-frame-time', description: JSON.stringify(result) });
      console.log(`narcosis frame time ${JSON.stringify(result)}`);
      expect(result.narcosed.sampleCount).toBe(300);
      // A coarse bound on the effects' cost, not a claim that they cost nothing.
      // Alone, the medians agree within about half a millisecond. Under the full
      // suite's load the narcosed page has mostly run slower, by around a
      // millisecond (the evidence lists every run with its numbers,
      // artifacts/wp-08/220/verification-visuals.json): the full-screen vignette
      // is a real blend in SwiftShader's CPU rasteriser. The bound allows that,
      // and it is far under a 16.67 ms frame. It does not tell a blur
      // apart, since a Pixi BlurFilter on the world measured 1.8 against 1.6 ms;
      // the wreck-narcosis reference frame (scripts/pixi-visual-check.mjs) does.
      expect(result.narcosed.medianMs).toBeLessThanOrEqual(result.sober.medianMs * 1.5 + 1);
    });
  });
}

// TEMPORARY (#341 diagnostics, removed before merge). Fresh Firefox browsers,
// each probing a blank page and starting a dive, and saying what Pixi drew
// with. "slow gfxtest" launches a hardlinked copy of the Firefox install whose
// GL probe helper (gfxtest in this build, glxtest in older ones) answers after
// 6 s, past GfxInfo's 4 s GFX_TEST_TIMEOUT (widget/gtk/GfxInfo.cpp): the
// parent then sets mGlxTestError and blocks FEATURE_WEBGL_OPENGL and
// FEATURE_WEBGL2, as a probe that runs slow on a cold runner would. "force"
// adds webgl.force-enabled, which passes those gates
// (dom/canvas/WebGLContext.cpp, CreateAndInitGL). Logs only.
test('i341 diagnostic: a slow gfxtest and webgl.force-enabled in Firefox', async ({ playwright, browserName }, testInfo) => {
  test.skip(browserName !== 'firefox', 'Firefox only');
  test.setTimeout(300000);
  const fs = require('node:fs');
  const path = require('node:path');
  const { execFileSync } = require('node:child_process');

  const install = path.dirname(playwright.firefox.executablePath());
  const tools = fs.readdirSync(install).filter((file) => /test$/.test(file));
  console.log(`[i341] firefox install ${install}, test tools: ${JSON.stringify(tools)}`);

  // A copy of the install, hardlinked, its GL probe helper a wrapper that
  // waits 6 s and then runs the real one.
  const helper = ['gfxtest', 'glxtest'].find((name) => tools.includes(name));
  let slowExecutable = null;
  if (process.platform === 'linux' && helper) {
    const copy = testInfo.outputPath('firefox-slow-gfxtest');
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    try {
      execFileSync('cp', ['-al', install, copy]);
    } catch {
      execFileSync('cp', ['-a', install, copy]);
    }
    const real = path.join(copy, `${helper}.real`);
    fs.renameSync(path.join(copy, helper), real);
    fs.writeFileSync(path.join(copy, helper), `#!/bin/sh\nsleep 6\nexec "${real}" "$@"\n`, { mode: 0o755 });
    slowExecutable = path.join(copy, path.basename(playwright.firefox.executablePath()));
  }
  console.log(`[i341] slow ${helper ?? 'helper'}: ${slowExecutable ?? 'not set up'}`);

  const force = { 'webgl.force-enabled': true };
  const variants = [
    { name: 'plain', options: {} },
    { name: 'force', options: { firefoxUserPrefs: force } },
  ];
  if (slowExecutable) {
    variants.push(
      { name: `slow ${helper}`, options: { executablePath: slowExecutable } },
      { name: `slow ${helper} + force`, options: { executablePath: slowExecutable, firefoxUserPrefs: force } },
    );
  }
  for (const { name, options } of variants) {
    const startedAt = Date.now();
    const browser = await playwright.firefox.launch({ headless: true, ...options });
    const launchMs = Date.now() - startedAt;
    const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
    const page = await context.newPage();
    const probe = await page.evaluate(PROBE_WEBGL);
    let scene = 'not started';
    try {
      await openWithClearedStorage(page);
      await acceptSafetyGate(page);
      await page.locator('[data-start-dive]').click();
      await page.locator('[data-renderer=pixi] canvas').waitFor({ timeout: 30000 });
      scene = await sceneContext(page);
    } catch (error) {
      scene = `error: ${String(error).split('\n')[0]}`;
    }
    const line = `variant ${name} (launch ${launchMs} ms): scene ${scene}, probe ${JSON.stringify(probe)}`;
    console.log(`[i341] ${line}`);
    testInfo.annotations.push({ type: 'i341-variant', description: line });
    await browser.close();
  }
});

