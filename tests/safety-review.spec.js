const { expect, test } = require('./helpers/pinned-seed.cjs');
const { beginDescent } = require('./helpers/start-dive.cjs');

// The safety text after the gate (#305, #137 C5). Legacy has no safety
// screen. This client's stays reachable from the setup screen: the gate's
// screen with Back in place of Accept. docs/decisions.md, the #305 row.

const { translate } = require('../src/app/i18n/catalog.ts');
const {
  SAFETY_ACKNOWLEDGEMENT_STORAGE_KEY: ACK_KEY,
  SAFETY_TEXT_VERSION,
} = require('../src/app/safety-acknowledgement.ts');

const LOCALE_KEY = 'diving-simulator.locale';
const SAVE_KEY = 'diving-simulator.save-game';

const gate = (page) => page.locator('[data-accept-safety]');
const setupScreen = (page) => page.locator('.setup-screen');
const safetyButton = (page) => page.locator('[data-setup-safety]');
const review = (page) => page.locator('[data-safety-review]');
const reviewSwitch = (page) => page.locator('[data-safety-review] [data-safety-locale]');
const backButton = (page) => page.locator('[data-safety-back]');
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

/** The review screen in `lang`: the gate's text, its switch, Back and no Accept. */
async function expectReviewIn(page, lang) {
  await expect(review(page)).toHaveCount(1);
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
  await expect(page.locator('.safety-eyebrow')).toHaveText(translate(lang, 'wreck.safety.eyebrow'));
  await expect(page.locator('#safety-heading')).toHaveText(translate(lang, 'wreck.safety.heading'));
  await expect(page.locator('.safety-summary')).toHaveText(translate(lang, 'wreck.safety.summary'));
  await expect(page.locator('.safety-notices li')).toHaveText([
    translate(lang, 'wreck.safety.training'),
    translate(lang, 'wreck.safety.emergency'),
  ]);
  await expect(page.locator('#safety-methodology summary')).toHaveText(translate(lang, 'wreck.safety.methodologyHeading'));
  await expect(page.locator('#safety-methodology p')).toHaveText(translate(lang, 'wreck.safety.methodology'));
  await expect(reviewSwitch(page)).toHaveText(translate(lang, 'setup.language.switch'));
  await expect(reviewSwitch(page)).toHaveAttribute('lang', lang === 'en' ? 'de' : 'en');
  await expect(backButton(page)).toHaveText(translate(lang, 'setup.unavailableSite.back'));
  await expect(gate(page)).toHaveCount(0);
  await expect(setupScreen(page)).toHaveCount(0);
}

/**
 * The control at `selector` is a 44 px target inside the viewport's width,
 * at least 8 px from each of `neighbours`.
 */
async function expectClearTarget(page, selector, neighbours, viewportWidth, label) {
  const button = await page.locator(selector).boundingBox();
  expect(button.width, `${label}: width`).toBeGreaterThanOrEqual(44);
  expect(button.height, `${label}: height`).toBeGreaterThanOrEqual(44);
  expect(button.x, `${label}: left edge`).toBeGreaterThanOrEqual(0);
  expect(button.x + button.width, `${label}: right edge`).toBeLessThanOrEqual(viewportWidth);
  for (const neighbour of neighbours) {
    const other = await page.locator(neighbour).boundingBox();
    const gapX = Math.max(button.x - (other.x + other.width), other.x - (button.x + button.width));
    const gapY = Math.max(button.y - (other.y + other.height), other.y - (button.y + button.height));
    expect(Math.round(Math.max(gapX, gapY)), `${label}: spacing to ${neighbour}`).toBeGreaterThanOrEqual(8);
  }
}

test.describe('the safety text after the gate', () => {
  test.use({ locale: 'en-GB' });

  test('by click: the review opens on its heading, methodology open, and Back restores the setup and focuses its button', async ({ page }) => {
    await openFresh(page);
    await acceptGate(page);
    await expect(safetyButton(page)).toHaveText(translate('en', 'wreck.safety.methodologyHeading'));

    // Settings made before the review.
    await page.locator('[data-setup-group=mode] [data-setup-option=tec]').check();
    await page.locator('[data-setup-stepper=oxygen] [data-setup-step=increase]').click();
    await page.locator('[data-setup-drills]').click();
    const oxygen = await page.locator('[data-setup-value=oxygen]').textContent();

    await safetyButton(page).click();
    await expectReviewIn(page, 'en');
    await expect(page.locator('#safety-heading')).toBeFocused();
    await expect(page.locator('#safety-methodology')).toHaveAttribute('open', '');
    // Nothing on it starts a dive or a setup key: Enter on the heading does nothing.
    await page.keyboard.press('Enter');
    await expect(review(page)).toHaveCount(1);

    await backButton(page).click();
    await setupScreen(page).waitFor();
    await expect(review(page)).toHaveCount(0);
    await expect(safetyButton(page)).toBeFocused();
    await expect(page.locator('[data-setup-group=mode] [data-setup-option=tec]')).toBeChecked();
    await expect(page.locator('[data-setup-value=oxygen]')).toHaveText(oxygen);
    await expect(page.locator('[data-setup-drills]')).toHaveAttribute('aria-pressed', 'true');
    // The review stores nothing but the language: the acknowledgement stands.
    expect(await stored(page, ACK_KEY)).toBe(String(SAFETY_TEXT_VERSION));

    // The setup's keys work again, and only on it.
    await page.keyboard.press('m');
    await expect(page.locator('[data-setup-group=mode] [data-setup-option=ccr]')).toBeChecked();
    await expect(safetyButton(page)).toBeFocused();
  });

  test('by keyboard, with a saved dive on offer: the language switch works, and Back keeps the language and the banner', async ({ page }) => {
    test.setTimeout(120_000);
    await openFresh(page);
    await acceptGate(page);
    await leaveASavedDive(page);
    await page.reload();
    await setupScreen(page).waitFor();
    await expect(page.locator('[data-resume-banner]')).toHaveCount(1);

    await safetyButton(page).focus();
    await page.keyboard.press('Enter');
    await expectReviewIn(page, 'en');
    await expect(page.locator('#safety-heading')).toBeFocused();

    // The switch redraws the review in place, methodology still open and the
    // focus on the switch, and keeps the choice.
    await reviewSwitch(page).focus();
    await page.keyboard.press('Enter');
    await expectReviewIn(page, 'de');
    await expect(reviewSwitch(page)).toBeFocused();
    await expect(page.locator('#safety-methodology')).toHaveAttribute('open', '');
    await expect.poll(() => stored(page, LOCALE_KEY)).toBe('de');
    // A methodology closed stays closed through another switch, and back.
    await page.locator('#safety-methodology summary').click();
    await expect(page.locator('#safety-methodology')).not.toHaveAttribute('open', '');
    await reviewSwitch(page).focus();
    await page.keyboard.press(' ');
    await expectReviewIn(page, 'en');
    await expect(page.locator('#safety-methodology')).not.toHaveAttribute('open', '');
    await page.keyboard.press(' ');
    await expectReviewIn(page, 'de');

    await backButton(page).focus();
    await page.keyboard.press('Enter');
    await setupScreen(page).waitFor();
    await expect(safetyButton(page)).toBeFocused();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page.locator('.setup-heading')).toHaveText(translate('de', 'setup.heading'));
    await expect(safetyButton(page)).toHaveText(translate('de', 'wreck.safety.methodologyHeading'));
    await expect(page.getByRole('note')).toHaveText(translate('de', 'result.simulationBoundary'));
    await expect(page.locator('.resume-banner-text')).toHaveText(translate('de', 'setup.resume.text'));

    // The saved dive is still the one on offer.
    await page.locator('[data-resume-continue]').click();
    await page.locator('[data-renderer=pixi] canvas').waitFor();
  });

  test('a banner discarded before the review stays gone after Back', async ({ page }) => {
    test.setTimeout(120_000);
    await openFresh(page);
    await acceptGate(page);
    await leaveASavedDive(page);
    await page.reload();
    await page.locator('[data-resume-discard]').click();
    await expect(page.locator('[data-resume-banner]')).toHaveCount(0);
    await safetyButton(page).click();
    await backButton(page).click();
    await setupScreen(page).waitFor();
    await expect(page.locator('[data-resume-banner]')).toHaveCount(0);
    expect(await stored(page, SAVE_KEY)).toBeNull();
  });
});

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  test.describe(`the safety text after the gate, by touch, at ${viewport.width}x${viewport.height}`, () => {
    test.use({ locale: 'en-GB', viewport, hasTouch: true, isMobile: true });

    test('taps open it, switch its language and go back; each button a 44 px target at least 8 px from its neighbours', async ({ page }) => {
      await openFresh(page);
      await gate(page).tap();
      await setupScreen(page).waitFor();
      await page.locator('[data-setup-group=mode] [data-setup-option=tec]').tap();

      for (const lang of ['en', 'de']) {
        await expectClearTarget(page, '[data-setup-safety]',
          ['[data-setup-locale]', '[data-setup-drills]', '[data-start-dive]'], viewport.width, `setup ${lang}`);
        await safetyButton(page).tap();
        await expectReviewIn(page, lang);
        await expectClearTarget(page, '[data-safety-back]',
          ['#safety-methodology summary', '[data-safety-locale]'], viewport.width, `review ${lang}`);
        await expectClearTarget(page, '[data-safety-locale]',
          ['#safety-methodology summary', '[data-safety-back]'], viewport.width, `review switch ${lang}`);
        if (lang === 'en') {
          await reviewSwitch(page).tap();
          await expectReviewIn(page, 'de');
          await expect(reviewSwitch(page)).toBeFocused();
        }
        await backButton(page).tap();
        await setupScreen(page).waitFor();
        await expect(safetyButton(page)).toBeFocused();
        await expect(page.locator('[data-setup-group=mode] [data-setup-option=tec]')).toBeChecked();
        await expect(page.locator('html')).toHaveAttribute('lang', 'de');
      }
      expect(await stored(page, LOCALE_KEY)).toBe('de');
    });
  });
}
