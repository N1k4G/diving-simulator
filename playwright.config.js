const os = require('node:os');
const { defineConfig } = require('@playwright/test');

// Playwright's default is one worker per two cores, which on a 14-core machine
// means seven headless Chromium instances doing WebGL and canvas work against a
// single-threaded static server. Under that load three different specs timed
// out intermittently — `reload-resume` (#130), `wreck-slice` (#126) and
// `game.spec` — none of which ever failed in isolation. Measured full-suite
// runs on 14 cores:
//
//   7 workers  ~40% of runs failed        ~31 s
//   4 workers  6 of 6 runs clean          ~21 s   <- also the fastest
//   2 workers  3 of 3 runs clean          ~35 s
//   1 worker   2 of 2 runs clean          ~36 s
//
// Parallelism past four was buying nothing and costing reliability. One worker
// per four cores, capped at four, keeps the fast case and stays conservative on
// a small CI runner.
const WORKERS = Math.max(1, Math.min(4, Math.ceil(os.cpus().length / 4)));

// #302: the same suite in three engines. `npm run test:e2e` and verify run the
// chromium project; pr.yml's `browsers` job runs firefox and webkit over the
// verified dist/. A test that drives the page through the Chrome DevTools
// Protocol (multi-touch input through Input.dispatchTouchEvent, the
// accessibility tree through Accessibility.getPartialAXTree) has no equivalent
// in the other two, so it carries the @chromium-only tag and runs in Chromium
// alone. A test that fails in one engine for a reason of that engine's is
// marked test.fixme for that engine only, with its issue number.
const CHROMIUM_ONLY = /@chromium-only/;

// #341: on the CI runner a shard's first Firefox session sometimes had no
// WebGL in any page. getContext('webgl') returned null with
// "WebglAllowWindowsNativeGl:false … Exhausted GL driver options.
// (FEATURE_FAILURE_WEBGL_EXHAUSTED_DRIVERS)", webgl2 with "AllowWebgl2:false",
// and Pixi silently drew with its canvas renderer; a later session had WebGL.
// Those two gates are set for the whole session from the parent's blocklist.
// What sets them is open. One candidate, read from Firefox's source, is its
// Linux GL probe helper (gfxtest) answering after the 4 s GFX_TEST_TIMEOUT on
// a cold launch (widget/gtk/GfxInfo.cpp); but a CI launch with gfxtest held
// back past that timeout (run 47819289047) still had WebGL without the pref.
// webgl.force-enabled skips both gates (dom/canvas/WebGLContext.cpp,
// CreateAndInitGL), so the context comes from Mesa's llvmpipe; where the gates
// were open it changes nothing. If the narcosis frame-time test's WebGL check
// fails in Firefox again, reopen #341.
const FIREFOX_USER_PREFS = { 'webgl.force-enabled': true };

module.exports = defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.js',
  timeout: 60000,
  workers: WORKERS,
  globalSetup: require.resolve('./tests/global-setup.js'),
  use: {
    baseURL: 'http://127.0.0.1:8080',
    headless: true,
  },
  reporter: [['list'], ['html', { open: 'never' }]],
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    {
      name: 'firefox',
      use: { browserName: 'firefox', launchOptions: { firefoxUserPrefs: FIREFOX_USER_PREFS } },
      grepInvert: CHROMIUM_ONLY,
    },
    { name: 'webkit', use: { browserName: 'webkit' }, grepInvert: CHROMIUM_ONLY },
  ],
});
