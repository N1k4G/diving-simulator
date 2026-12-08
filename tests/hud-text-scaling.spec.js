const { expect, test } = require('./helpers/pinned-seed.cjs');
const { textZoom } = require('./helpers/text-zoom.cjs');
const { descendTo } = require('./helpers/start-dive.cjs');

// WORK IN PROGRESS: measurement harness.

const SAVE_KEY = 'diving-simulator.save-game';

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

const widerFonts = (page) =>
  page.addStyleTag({
    content: ':root, body, .wreck-shell { font-family: Verdana, "DejaVu Sans", sans-serif !important; } .wreck-hud dd { font-family: "Lucida Console", "DejaVu Sans Mono", monospace !important; }',
  });

const MODES = {
  rec: { mode: 'rec', tanks: 0, edit: () => {} },
  tec: { mode: 'tec', tanks: 3, edit: () => {} },
  ccr: { mode: 'ccr', tanks: 0, edit: () => {} },
  ccrO2: { mode: 'ccr', tanks: 0, edit: (state) => { state.ccr.oxygenCylinderPressureBar = 25; } },
};

async function makeSave(browser, { mode, tanks, edit }) {
  const context = await browser.newContext({ locale: 'en-GB' });
  const page = await context.newPage();
  await page.goto('/dist/');
  await page.locator('[data-accept-safety]').click();
  await page.locator(`[data-setup-group=mode] [data-setup-option=${mode}]`).check();
  for (let i = 0; i < tanks; i += 1) await page.locator('[data-setup-tank-add]').click();
  await page.locator('[data-start-dive]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await descendTo(page, 1);
  const saved = await page
    .waitForFunction((key) => {
      const parsed = JSON.parse(window.localStorage.getItem(key) ?? 'null');
      return parsed !== null && parsed.state.elapsedTimeS > 0 ? parsed : null;
    }, SAVE_KEY)
    .then((handle) => handle.jsonValue());
  await context.close();
  const pressureBar = 1 + 9 / 10;
  Object.assign(saved.state, {
    depthM: 9,
    maxDepthM: 20,
    verticalVelocityMpm: 0,
    bcdGasSurfaceLiters: (7 + 2 - 3 - 5 * Math.pow(1 / pressureBar, 0.7)) * pressureBar,
    safetyStop: { needed: true, countdownStarted: true, remainingS: 172, paused: true, complete: false },
  });
  edit(saved.state);
  return JSON.stringify(saved);
}

async function openDive(browser, { locale, touch, size, zoom, save }) {
  const context = await browser.newContext({
    locale,
    viewport: { width: size.width, height: size.height },
    hasTouch: touch,
    isMobile: touch,
  });
  const page = await context.newPage();
  await textZoom(page, zoom.scale, { model: zoom.model });
  await page.addInitScript(PIN_FRAMES);
  await page.goto('/dist/');
  await page.evaluate(([key, value]) => {
    window.localStorage.setItem(key, value);
    window.localStorage.setItem('diving-simulator.safety-acknowledged', '1');
    window.localStorage.setItem('diveSim_hintsDone', '1');
  }, [SAVE_KEY, save]);
  await page.reload();
  await page.locator('[data-resume-continue]').click();
  await page.locator('[data-renderer=pixi] canvas').waitFor();
  await widerFonts(page);
  await page.evaluate(() => window.__stepFrames(10));
  return { context, page };
}

async function stage(page, { width, height }) {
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

async function press(page, key) {
  await page.keyboard.press(key);
  await page.evaluate(() => window.__stepFrames(3));
}

/** Opens or closes the gas page (I steps through its pages, then closes) or the instructor panel (L). */
async function setPanel(page, which, open) {
  const selector = which === 'gas' ? '[data-gas-info]' : '.instructor-panel';
  const key = which === 'gas' ? 'i' : 'l';
  for (let i = 0; i < 6; i += 1) {
    const shown = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      return el !== null && !el.hidden && el.getClientRects().length > 0;
    }, selector);
    if (shown === open) return true;
    await press(page, key);
  }
  return false;
}

/**
 * Measured inside the page: the four priority readouts whole and uncovered,
 * the 8 px rule, and the HUD's font sizes.
 */
function inspectHud() {
  const out = [];
  const margins = { rule8: Infinity, chipToHud: Infinity, readout: Infinity };
  const drawn = (el) => {
    if (!el || el.getClientRects().length === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden';
  };
  const textRects = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
  };
  const meet = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5
    && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
  const apart = (a, b) => Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom);
  const nameOf = (el) => el.dataset.control ?? el.getAttribute('aria-label') ?? el.className;
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const hud = document.querySelector('.wreck-hud');
  const hudBox = hud.getBoundingClientRect();

  const covers = [];
  const buttons = [...document.querySelectorAll('.wreck-shell button')].filter(drawn);
  for (const b of buttons) covers.push({ name: nameOf(b), rects: [b.getBoundingClientRect()] });
  const BLOCKS = {
    chip: '.status-chip',
    speed: '.speed-chip',
    keys: '.controls-hint',
    warning: '.wreck-warning',
    hint: '.onboarding-hint',
    instructor: '.instructor-panel',
    gasInfo: '[data-gas-info]',
    notice: '[data-persistence-notice]',
  };
  for (const [name, sel] of Object.entries(BLOCKS)) {
    const el = document.querySelector(sel);
    if (drawn(el)) covers.push({ name, rects: [el.getBoundingClientRect()] });
  }
  for (const sel of ['.wreck-eyebrow', '.wreck-title']) {
    const el = document.querySelector(sel);
    if (drawn(el)) covers.push({ name: sel, rects: textRects(el) });
  }

  const warning = document.querySelector('.wreck-warning');
  const hiddenByLayout = [];
  if (drawn(warning)) warning.style.pointerEvents = 'auto';
  try {
    for (const metric of ['depth', 'ndl', 'ascentRate', 'gas', 'oxygenCylinder', 'diluentCylinder']) {
      const row = hud.querySelector(`[data-hud-metric="${metric}"]`);
      if (!row || row.hidden) continue;
      if (!drawn(row)) {
        if (['depth', 'ndl', 'ascentRate'].includes(metric)) out.push(`${metric} is not drawn`);
        else hiddenByLayout.push(metric);
        continue;
      }
      const rects = {};
      for (const [what, el] of [['label', row.querySelector('dt')], ['value', row.querySelector('dd')]]) {
        rects[what] = textRects(el);
        if (rects[what].length === 0) out.push(`${metric} ${what} has no text drawn`);
        if (el.scrollWidth > el.clientWidth + 1) out.push(`${metric} ${what} is cut (${el.scrollWidth} in ${el.clientWidth})`);
        if (getComputedStyle(el).textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth) out.push(`${metric} ${what} ends in an ellipsis`);
        let flagged = false;
        for (const r of rects[what]) {
          if (r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5) out.push(`${metric} ${what} runs off the screen`);
          for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
            const cs = getComputedStyle(a);
            if (a !== hud && cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
            const b = a.getBoundingClientRect();
            const tol = a === hud ? 1.5 : 0.5;
            if (r.left < b.left - tol || r.right > b.right + tol || r.top < b.top - tol || r.bottom > b.bottom + tol) {
              out.push(`${metric} ${what} runs out of ${a.className || a.tagName} (${Math.round(r.left)}..${Math.round(r.right)} x ${Math.round(r.top)}..${Math.round(r.bottom)} in ${Math.round(b.left)}..${Math.round(b.right)} x ${Math.round(b.top)}..${Math.round(b.bottom)})`);
              break;
            }
          }
          for (const c of covers) {
            for (const cr of c.rects) {
              margins.readout = Math.min(margins.readout, apart(r, cr));
              if (meet(r, cr)) out.push(`${metric} ${what} meets ${c.name}`);
            }
          }
          const y = r.top + r.height / 2;
          for (const x of [r.left + 1, r.left + r.width / 2, r.right - 1]) {
            const hit = document.elementFromPoint(x, y);
            if (!flagged && (!hit || !row.contains(hit))) {
              out.push(`${metric} ${what} is under ${hit ? (hit.className || hit.tagName) : 'nothing'}`);
              flagged = true;
            }
          }
        }
      }
      for (const a of rects.label || []) {
        for (const b of rects.value || []) if (meet(a, b)) out.push(`${metric}: the label and the value meet`);
      }
    }
  } finally {
    warning.style.pointerEvents = '';
  }

  // The 8 px rule: the controls and the blocks, as tests/short-landscape.spec.js.
  const items = buttons.map((b) => ({ name: nameOf(b), el: b, r: b.getBoundingClientRect() }));
  for (const [name, sel] of Object.entries({ hud: '.wreck-hud', gasInfo: '[data-gas-info]', instructor: '.instructor-panel', keys: '.controls-hint', chip: '.status-chip', notice: '[data-persistence-notice]' })) {
    const el = document.querySelector(sel);
    if (drawn(el)) items.push({ name, el, r: el.getBoundingClientRect() });
  }
  const rule8 = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i];
      const b = items[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const gap = apart(a.r, b.r);
      const pair = [a.name, b.name].sort().join('/');
      if (pair === 'chip/hud') {
        margins.chipToHud = Math.min(margins.chipToHud, gap);
        if (gap < -0.5) rule8.push(`the chip meets the HUD panel`);
      } else {
        margins.rule8 = Math.min(margins.rule8, gap);
        if (gap < 7.9) rule8.push(`${a.name} and ${b.name} are ${Math.round(gap)} px apart`);
      }
    }
  }
  for (const sel of ['.wreck-eyebrow', '.wreck-title']) {
    const el = document.querySelector(sel);
    if (!drawn(el)) continue;
    for (const r of textRects(el)) if (meet(r, hudBox)) rule8.push(`${sel} text meets the HUD panel`);
  }
  for (const { name, r } of items) {
    if (name.length && items.find((it) => it.r === r).el.tagName === 'BUTTON' && (r.width < 43.5 || r.height < 43.5)) {
      rule8.push(`${name} is ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
  }

  const fonts = {};
  for (const el of document.querySelectorAll('.wreck-hud dt, .wreck-hud dd, .wreck-warning, [data-gas-info] *')) {
    if (!drawn(el)) continue;
    const row = el.closest('[data-hud-metric]');
    const key = row ? `${row.dataset.hudMetric} ${el.tagName}` : `${el.className || el.tagName}`;
    if (!(key in fonts)) fonts[key] = parseFloat(getComputedStyle(el).fontSize);
  }
  return { readouts: out, rule8, margins, fonts, hiddenByLayout };
}

const TOUCH_SIZES = [
  { name: '390x844', width: 390, height: 844 },
  { name: '360x640', width: 360, height: 640 },
  { name: '844x390', width: 844, height: 390 },
  { name: '667x375', width: 667, height: 375 },
];
const DESK = [{ name: '1280x720', width: 1280, height: 720 }];
const ZOOMS = (process.env.HUD_ZOOMS || 'text:1,text:1.15,text:1.3,root:1.3').split(',').map((z) => {
  const [model, scale] = z.split(':');
  return { model, scale: Number(scale) };
});

const saves = {};
for (const [modeName, mode] of Object.entries(MODES)) {
  test.describe(`measure ${modeName}`, () => {
    test.beforeAll(async ({ browser }) => {
      test.setTimeout(120_000);
      saves[modeName] = await makeSave(browser, mode);
    });
    for (const locale of ['en-GB', 'de-DE']) {
      for (const zoom of ZOOMS) {
        for (const touch of [true, false]) {
          test(`${modeName} ${locale} ${zoom.model} ${zoom.scale} ${touch ? 'touch' : 'desktop'}`, async ({ browser }) => {
            test.setTimeout(180_000);
            const sizes = touch ? TOUCH_SIZES : DESK;
            const { context, page } = await openDive(browser, { locale, touch, size: sizes[0], zoom, save: saves[modeName] });
            const lines = [];
            for (const size of sizes) {
              await stage(page, size);
              for (const panel of ['plain', 'gas page', 'instructor']) {
                if (panel === 'gas page' && !(await setPanel(page, 'gas', true))) continue;
                if (panel === 'instructor' && !(await setPanel(page, 'instructor', true))) continue;
                await page.evaluate(() => window.__stepFrames(2));
                const r = await page.evaluate(inspectHud); r.open = await page.evaluate(() => [...document.querySelectorAll(".instructor-panel, [data-gas-info]")].filter((e) => !e.hidden && e.getClientRects().length).map((e) => e.className).join("+"));
                const m = r.margins;
                const fmt = (v) => (Number.isFinite(v) ? v.toFixed(1) : '-');
                if (process.env.HUD_DUMP) {
                  const dump = await page.evaluate(() => [...document.querySelectorAll('.wreck-shell *')]
                    .filter((el) => el.tagName !== 'CANVAS' && !el.classList.contains('hud-scale-probe'))
                    .map((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return `${el.tagName}.${el.className} ${r.left.toFixed(2)},${r.top.toFixed(2)},${r.width.toFixed(2)},${r.height.toFixed(2)} ${cs.fontSize} ${cs.padding} ${cs.gap}`; })
                    .join(String.fromCharCode(10)));
                  require('fs').appendFileSync(process.env.HUD_DUMP, `== ${modeName} ${locale} ${zoom.model} ${zoom.scale} ${size.name} ${panel}${String.fromCharCode(10)}${dump}${String.fromCharCode(10)}`);
                }
                if (process.env.HUD_DIAG) {
                  lines.push(`DIAG ${size.name} ${panel}: ` + await page.evaluate(() => {
                    const hud = document.querySelector('.wreck-hud');
                    const cs = getComputedStyle(hud);
                    const rows = [...hud.querySelectorAll(':scope > div')].filter((r) => r.getClientRects().length).map((r) => {
                      const dt = r.querySelector('dt'); const dd = r.querySelector('dd');
                      r.style.width = 'min-content'; const minW = Math.round(r.getBoundingClientRect().width); r.style.width = '';
                      return `${r.dataset.hudMetric} min=${minW} row=${Math.round(r.getBoundingClientRect().width)} dt=${Math.round(dt.getBoundingClientRect().width)}"${dt.textContent}" dd=${Math.round(dd.getBoundingClientRect().width)}"${dd.textContent}"`;
                    });
                    const t = document.querySelector('.wreck-topbar').getBoundingClientRect();
                    const id = document.querySelector('.wreck-identity').getBoundingClientRect();
                    const chip = document.querySelector('.status-chip').getBoundingClientRect();
                    return `hud w=${Math.round(hud.getBoundingClientRect().width)} top=${Math.round(hud.getBoundingClientRect().top)} cols=${cs.gridTemplateColumns} | identity ${Math.round(id.top)}..${Math.round(id.bottom)} chip ${Math.round(chip.top)}..${Math.round(chip.bottom)} topbar ${Math.round(t.bottom)} // ` + rows.join(' // ');
                  }));
                }
                lines.push(`MEASURE|${modeName}|${locale}|${zoom.model}|${zoom.scale}|${size.name}|${panel}|readouts:${r.readouts.join('; ') || 'ok'}|rule8:${r.rule8.join('; ') || 'ok'}|m8=${fmt(m.rule8)} chipHud=${fmt(m.chipToHud)} readout=${fmt(m.readout)}|open:${r.open}|hidden:${r.hiddenByLayout.join(',')}|fonts:${JSON.stringify(r.fonts)}`);
                if (panel === 'gas page') await setPanel(page, 'gas', false);
                if (panel === 'instructor') await setPanel(page, 'instructor', false);
              }
            }
            console.log(lines.join('\n'));
            await context.close();
            expect(true).toBe(true);
          });
        }
      }
    }
  });
}
