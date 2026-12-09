const { expect, test } = require('./helpers/pinned-seed.cjs');
const { textZoom } = require('./helpers/text-zoom.cjs');
const { check } = require('./helpers/text-scaling-checks.cjs');

// Large text on the pre-dive screens (#169): the safety gate and the setup
// screen reflow instead of scrolling sideways or clipping, keep their 44 px
// targets 8 px apart, and keep the stepper's value off its buttons.
//
// The text is scaled the way Android's WebView scales it, which is the shell
// this client ships in (text multiplier, rem boxes unchanged, 130 / 150 /
// 200 %), and once the way Chrome and a desktop browser do (root font size,
// 200 %). tests/helpers/text-zoom.cjs says why, and
// tests/helpers/text-scaling-checks.cjs holds the checks. The dive HUD is
// tests/hud-text-scaling.spec.js's; the post-dive, game-over, help and
// unavailable-site screens are tests/result-text-scaling.spec.js's.

const LOCALES = ['en-GB', 'de-DE'];
const ZOOMS = [
  { model: 'text', scale: 1 },
  { model: 'text', scale: 1.3 },
  { model: 'text', scale: 1.5 },
  { model: 'text', scale: 2 },
  { model: 'root', scale: 1.3 },
  { model: 'root', scale: 2 },
];
// The small phones, where a row has the least room, run at 100 % and at 200 %.
const SMALL_ZOOMS = [ZOOMS[0], ZOOMS[3], ZOOMS[5]];
const VIEWPORTS = [
  { name: 'portrait 390x844', width: 390, height: 844, zooms: ZOOMS },
  { name: 'landscape 844x390', width: 844, height: 390, zooms: ZOOMS },
  { name: 'phone 360x640', width: 360, height: 640, zooms: SMALL_ZOOMS },
  { name: 'phone 320x568', width: 320, height: 568, zooms: SMALL_ZOOMS },
];

for (const locale of LOCALES) {
  for (const viewport of VIEWPORTS) {
    for (const { model, scale } of viewport.zooms) {
      test.describe(`text scaling ${locale} ${viewport.name} ${model} ${Math.round(scale * 100)} %`, () => {
        test.use({ locale, viewport: { width: viewport.width, height: viewport.height } });

        test('the safety gate and every setup state reflow', async ({ page }) => {
          await textZoom(page, scale, { model });
          const problems = [];
          await page.goto('/dist/');
          await page.locator('[data-accept-safety]').waitFor();

          await check(page, problems, 'gate', '.safety-gate', '[data-accept-safety]');
          await page.locator('#safety-methodology summary').click();
          await check(page, problems, 'gate with the methodology open', '.safety-gate', '[data-accept-safety]');

          await page.locator('[data-accept-safety]').click();
          await page.locator('.setup-screen').waitFor();
          const setup = (label) => check(page, problems, label, '.setup-screen', '[data-start-dive]');
          await setup('setup recreational');

          await page.locator('[data-setup-group=mode] [data-setup-option=tec]').check();
          await setup('setup technical');
          const add = page.locator('[data-setup-tank-add]');
          for (let i = 0; i < 6 && await add.isEnabled(); i += 1) await add.click();
          const tabs = await page.locator('[data-setup-tab]').count();
          for (let i = 0; i < tabs; i += 1) {
            await page.locator(`[data-setup-tab="${i}"]`).click();
            await setup(`setup technical, cylinder ${i + 1} of ${tabs}`);
          }

          await page.locator('[data-setup-group=mode] [data-setup-option=ccr]').check();
          await setup('setup rebreather');

          await page.locator('[data-setup-group=mode] [data-setup-option=rec]').check();
          const sites = await page.locator('[data-setup-group=site] input')
            .evaluateAll((els) => els.map((el) => ({ value: el.dataset.setupOption, disabled: el.disabled })));
          for (const site of sites.filter((s) => !s.disabled)) {
            await page.locator(`[data-setup-group=site] [data-setup-option=${site.value}]`).check();
            await setup(`setup site ${site.value}`);
          }

          await page.locator('[data-setup-safety]').click();
          await page.locator('[data-safety-back]').waitFor();
          await check(page, problems, 'safety text reviewed from the setup', '.safety-gate', '[data-safety-back]');

          expect(problems, problems.join('\n')).toEqual([]);
        });
      });
    }
  }
}

test.describe('the safety gate at 100 %', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the methodology disclosure is a 44 px target', async ({ page }) => {
    await page.goto('/dist/');
    const box = await page.locator('#safety-methodology summary').boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
  });
});
