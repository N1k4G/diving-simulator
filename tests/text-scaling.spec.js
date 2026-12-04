const { expect, test } = require('./helpers/pinned-seed.cjs');
const { textZoom } = require('./helpers/text-zoom.cjs');

// Large text on the pre-dive screens (#169): the safety gate and the setup
// screen reflow instead of scrolling sideways or clipping, keep their 44 px
// targets 8 px apart, and keep the stepper's value off its buttons.
//
// The text is scaled the way Android's WebView scales it, which is the shell
// this client ships in (text multiplier, rem boxes unchanged, 130 / 150 /
// 200 %), and once the way Chrome and a desktop browser do (root font size,
// 200 %). tests/helpers/text-zoom.cjs says why. The dive HUD is not under
// test: it waits for the owner's decisions on #169 (docs/decisions.md, "Text
// scaling").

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

/**
 * Measured inside the page. Returns one string per problem found in `screen`:
 * sideways scroll, text cut off or outside its screen, a control under 44 px
 * or closer than 8 px to another, and a stepper value that meets its buttons.
 */
function inspectScreen(screenSelector) {
  const problems = [];
  const screen = document.querySelector(screenSelector);
  if (!screen) return [`${screenSelector} is not on screen`];
  const vw = document.documentElement.clientWidth;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !el.closest('[hidden]');
  };
  const name = (el) => {
    const cls = el.className && typeof el.className === 'string' ? `.${el.className.trim().split(' ')[0]}` : '';
    return `${el.tagName.toLowerCase()}${cls} "${(el.textContent || '').trim().slice(0, 24)}"`;
  };

  const se = document.scrollingElement;
  if (se.scrollWidth > se.clientWidth) problems.push(`document scrolls sideways: ${se.scrollWidth} in ${se.clientWidth}`);
  if (screen.scrollWidth > screen.clientWidth) problems.push(`${screenSelector} scrolls sideways: ${screen.scrollWidth} in ${screen.clientWidth}`);

  const all = [...screen.querySelectorAll('*')].filter(visible);
  const screenRect = screen.getBoundingClientRect();
  for (const el of all) {
    const cs = getComputedStyle(el);
    const clips = /(hidden|clip|auto|scroll)/.test(cs.overflowX);
    const isLabel = /^(LABEL|LEGEND|BUTTON|SUMMARY|DT|DD)$/.test(el.tagName);
    if ((clips || isLabel) && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) {
      problems.push(`${name(el)} is cut: ${el.scrollWidth} in ${el.clientWidth}`);
    }
    if (cs.textOverflow === 'ellipsis') problems.push(`${name(el)} uses an ellipsis`);
  }
  const withText = all.filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()));
  for (const el of withText) {
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    if (r.right > screenRect.right + 1 || r.left < screenRect.left - 1 || r.right > vw + 1 || r.left < -1) {
      problems.push(`${name(el)} runs outside the screen: ${Math.round(r.left)}..${Math.round(r.right)} of ${Math.round(screenRect.left)}..${Math.round(screenRect.right)}`);
    }
  }

  const targets = [];
  for (const el of screen.querySelectorAll('button, summary, a[href], input')) {
    const box = el.tagName === 'INPUT' ? el.closest('label') ?? el : el;
    if (box.disabled || !visible(box) || targets.some((t) => t.box === box)) continue;
    targets.push({ box, r: box.getBoundingClientRect() });
  }
  for (const { box, r } of targets) {
    if (r.width < 43.5 || r.height < 43.5) problems.push(`${name(box)} is a ${Math.round(r.width)}x${Math.round(r.height)} target`);
  }
  for (let i = 0; i < targets.length; i += 1) {
    for (let j = i + 1; j < targets.length; j += 1) {
      const a = targets[i];
      const b = targets[j];
      if (a.box.contains(b.box) || b.box.contains(a.box)) continue;
      const gap = Math.max(a.r.left - b.r.right, b.r.left - a.r.right, a.r.top - b.r.bottom, b.r.top - a.r.bottom);
      if (gap < 7.5) problems.push(`${name(a.box)} and ${name(b.box)} are ${Math.round(gap)} px apart`);
    }
  }

  for (const row of screen.querySelectorAll('[data-setup-stepper]')) {
    // The buttons and the value stand on one line: the same centre height.
    const parts = [...row.querySelectorAll('[data-setup-step], [data-setup-value]')];
    const centres = parts.map((el) => el.getBoundingClientRect()).map((r) => r.top + r.height / 2);
    if (Math.max(...centres) - Math.min(...centres) > 1) {
      problems.push(`stepper ${row.dataset.setupStepper}: the buttons and the value are not on one line`);
    }
    const value = row.querySelector('[data-setup-value]');
    const range = document.createRange();
    range.selectNodeContents(value);
    const text = range.getBoundingClientRect();
    const box = value.getBoundingClientRect();
    for (const button of row.querySelectorAll('[data-setup-step]')) {
      const b = button.getBoundingClientRect();
      for (const [what, r] of [['text', text], ['box', box]]) {
        if (Math.min(r.right, b.right) > Math.max(r.left, b.left) && Math.min(r.bottom, b.bottom) > Math.max(r.top, b.top)) {
          problems.push(`stepper ${row.dataset.setupStepper}: value ${what} meets the ${button.dataset.setupStep} button`);
        }
      }
    }
  }
  return problems;
}

/** The screen's one primary button can be scrolled to and is the topmost thing at its centre. */
function primaryReachable(selector) {
  const button = document.querySelector(selector);
  if (!button) return `${selector} is not on screen`;
  button.scrollIntoView({ block: 'center' });
  const r = button.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  if (r.left < 0 || r.right > vw + 0.5 || r.top < 0 || r.bottom > vh + 0.5) {
    return `${selector} is outside the window after scrolling: ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.right)},${Math.round(r.bottom)} in ${vw}x${vh}`;
  }
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return top && button.contains(top) ? null : `${selector} is covered by ${top && top.tagName}`;
}

async function settle(page) {
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }));
}

async function check(page, problems, label, screen, primary) {
  await settle(page);
  for (const problem of await page.evaluate(inspectScreen, screen)) problems.push(`${label}: ${problem}`);
  if (primary) {
    const reach = await page.evaluate(primaryReachable, primary);
    if (reach) problems.push(`${label}: ${reach}`);
  }
}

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
