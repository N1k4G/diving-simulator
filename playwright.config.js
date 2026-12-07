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

// #341: on Linux, Firefox learns the GL driver from a helper process
// (gfxtest) and waits 4 s for it (GFX_TEST_TIMEOUT, widget/gtk/GfxInfo.cpp).
// On the CI runner's first, cold launch the helper can be late. Firefox then
// blocks native GL and WebGL 2 for the whole session, and every page's
// getContext('webgl') returns null ("WebglAllowWindowsNativeGl:false …
// Exhausted GL driver options"), so Pixi silently draws with its canvas
// renderer. webgl.force-enabled passes those two gates
// (WebGLContext::CreateAndInitGL) and the context comes from Mesa's llvmpipe
// as in any other session. Where the probe answered in time it changes
// nothing.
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
