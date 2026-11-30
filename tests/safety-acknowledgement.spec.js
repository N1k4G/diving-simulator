const { expect, test } = require('./helpers/pinned-seed.cjs');
const { beginDescent } = require('./helpers/start-dive.cjs');

// The first-run safety acknowledgement (#305, #137 C5). Legacy has no safety
// screen and keeps no acknowledgement. This client asks once per version of
// the safety text: Accept keeps the version in the page's storage, and a
// load that finds it opens on the setup screen. The safety text after the
// gate is tests/safety-review.spec.js. docs/decisions.md, the #305 row.

const { translate } = require('../src/app/i18n/catalog.ts');
const {
  SAFETY_ACKNOWLEDGEMENT_STORAGE_KEY: ACK_KEY,
  SAFETY_TEXT_VERSION,
} = require('../src/app/safety-acknowledgement.ts');

const SAVE_KEY = 'diving-simulator.save-game';

const gate = (page) => page.locator('[data-accept-safety]');
const setupScreen = (page) => page.locator('.setup-screen');
const stored = (page, key) => page.evaluate((name) => window.localStorage.getItem(name), key);

/** The page with nothing stored, the gate up. */
async function openFresh(page) {
  await page.goto('/dist/');
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await gate(page).waitFor();
}

async function acceptGate(page) {
  await gate(page).click();
  await setupScreen(page).waitFor();
}

/** Starts a dive and waits until its save holds dive time. */
async function leaveASavedDive(page) {
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await beginDescent(page);
  await page.waitForFunction((key) => {
    const raw = window.localStorage.getItem(key);
    return raw !== null && JSON.parse(raw).state.elapsedTimeS > 0;
  }, SAVE_KEY, { timeout: 60_000 });
}

test.describe('the acknowledgement', () => {
  test.use({ locale: 'en-GB' });

  test('the first load shows the gate; after Accept a reload opens on the setup screen, focused on its heading', async ({ page }) => {
    await openFresh(page);
    expect(await stored(page, ACK_KEY)).toBeNull();
    await expect(setupScreen(page)).toHaveCount(0);

    await acceptGate(page);
    expect(await stored(page, ACK_KEY)).toBe(String(SAFETY_TEXT_VERSION));

    await page.reload();
    await setupScreen(page).waitFor();
    await expect(gate(page)).toHaveCount(0);
    await expect(page.locator('.safety-gate')).toHaveCount(0);
    await expect(page.locator('#setup-heading')).toBeFocused();
    // The use boundary stays in view without the gate: legacy's line under
    // the setup's title, as a note (USE-BOUNDARY-001).
    await expect(page.getByRole('note')).toHaveText(translate('en', 'result.simulationBoundary'));
    await expect(page.getByRole('note')).toBeInViewport();
    // And the dive starts from it as from the setup after Accept.
    await page.locator('[data-start-dive]').click();
    await page.locator('[data-renderer=pixi] canvas').waitFor();
  });

  test('with a saved dive on offer, the reload opens on the setup focused on the banner\'s line', async ({ page }) => {
    test.setTimeout(120_000);
    await openFresh(page);
    await acceptGate(page);
    await leaveASavedDive(page);

    await page.reload();
    await setupScreen(page).waitFor();
    await expect(gate(page)).toHaveCount(0);
    await expect(page.locator('#resume-banner-text')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('[data-resume-continue]')).toBeFocused();
  });

  for (const [label, value] of [
    ['an older version', String(SAFETY_TEXT_VERSION - 1)],
    ['a newer version', String(SAFETY_TEXT_VERSION + 1)],
    ['a malformed value', 'true'],
    ['a version with a leading zero', `0${SAFETY_TEXT_VERSION}`],
  ]) {
    test(`${label} stored asks again, and Accept stores the current one`, async ({ page }) => {
      await openFresh(page);
      await page.evaluate(([key, v]) => window.localStorage.setItem(key, v), [ACK_KEY, value]);
      await page.reload();
      await gate(page).waitFor();
      await expect(setupScreen(page)).toHaveCount(0);
      await acceptGate(page);
      expect(await stored(page, ACK_KEY)).toBe(String(SAFETY_TEXT_VERSION));
    });
  }

  test('storage blocked: the gate on every load, and the setup and the dive still work', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get: () => {
          throw new DOMException('The operation is insecure.', 'SecurityError');
        },
      });
    });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/dist/');
    await acceptGate(page);
    await page.reload();
    await gate(page).waitFor();
    await expect(setupScreen(page)).toHaveCount(0);
    await acceptGate(page);
    await expect(page.locator('#setup-heading')).toBeFocused();
    await page.locator('[data-start-dive]').click();
    await page.locator('[data-renderer=pixi] canvas').waitFor();
    expect(errors).toEqual([]);
  });

  test('a write the store refuses: Accept still opens the setup, and the next load asks again', async ({ page }) => {
    await openFresh(page);
    // A full quota for this key alone, as Storage.setItem throws then.
    await page.evaluate((key) => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function refuse(name, value) {
        if (name === key) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        return setItem.call(this, name, value);
      };
    }, ACK_KEY);
    await acceptGate(page);
    await expect(page.locator('#setup-heading')).toBeFocused();
    expect(await stored(page, ACK_KEY)).toBeNull();
    await page.reload();
    await gate(page).waitFor();
  });
});
