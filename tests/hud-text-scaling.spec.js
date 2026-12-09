const { expect, test } = require('./helpers/pinned-seed.cjs');
const { textZoom } = require('./helpers/text-zoom.cjs');
const { descendTo } = require('./helpers/start-dive.cjs');

// The dive HUD under large text (#169, owner decision 2026-12-08). Up to
// 130 % it scales with the text, and depth, NDL (or the ceiling), the ascent
// rate and the gas stay whole and uncovered, in both orientations and every
// dive state, with the topbar's name and chip clear of the panel and every
// control 8 px from the panel, the chip and the other controls. Above 130 %
// the HUD keeps its size at 130 %, as a device's display does (the stated
// exception to WCAG 1.4.4 in docs/decisions.md), and the four readouts stay
// whole and uncovered.
//
// The text is scaled as Android's WebView scales it (a multiplier on font
// sizes, rem boxes as they are) and as a root font size does
// (tests/helpers/text-zoom.cjs). Each dive is resumed at 9 m at a paused
// safety stop (the stop's row shows) on frames stepped by hand, in the fonts
// of the Linux runner (Verdana and Lucida Console stand in for DejaVu where
// they are not installed, as in tests/short-landscape.spec.js), and looked at
// plain, with the gas page open and with the instructor panel open. The
// least margins are logged and noted on the test: rule 8 of the layout
// rules in docs/decisions.md quotes them from the Linux runner.
//
// The whole matrix runs in Chromium; Firefox and WebKit run a rebreather
// with its O2 cylinder low, the tallest HUD, at 130 % and 200 %, and one
// bailed out at 130 %.

const SAVE_KEY = 'diving-simulator.save-game';

/** The page's frames, stepped by hand (tests/short-landscape.spec.js). */
const PIN_FRAMES = () => {
  let now = 0;
  let queue = [];
  // The browser's own frames, on which ResizeObservers report (settle, below).
  window.__realFrame = window.requestAnimationFrame.bind(window);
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

/**
 * The dive states: open circuit, four cylinders, a rebreather, one whose O2
 * cylinder is low (a danger row and a warning), and one bailed out to its
 * diluent (B, pressed once the dive is resumed: the cylinder's row reads
 * "Bailout · diluent cylinder", the O2 cylinder's row still shows).
 */
const DIVES = {
  rec: { mode: 'rec', cylinders: 1 },
  tec: { mode: 'tec', cylinders: 4 },
  ccr: { mode: 'ccr' },
  ccrO2: { mode: 'ccr', edit: (state) => { state.ccr.oxygenCylinderPressureBar = 25; } },
  ccrBail: { mode: 'ccr', keys: ['b'] },
};

const saves = new Map();

/** A save of `mode` at 9 m, neutral, its safety stop paused, made once per worker. */
async function saveFor(browser, { mode, cylinders = 1, edit = () => {} }) {
  const key = `${mode} ${cylinders}`;
  if (!saves.has(key)) {
    const context = await browser.newContext({ locale: 'en-GB' });
    const page = await context.newPage();
    await page.goto('/dist/');
    await page.locator('[data-accept-safety]').click();
    await page.locator(`[data-setup-group=mode] [data-setup-option=${mode}]`).check();
    for (let i = 1; i < cylinders; i += 1) await page.locator('[data-setup-tank-add]').click();
    await page.locator('[data-start-dive]').click();
    await page.locator('[data-renderer=pixi] canvas').waitFor();
    await descendTo(page, 1);
    const saved = await page
      .waitForFunction((storageKey) => {
        const parsed = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null');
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
    saves.set(key, saved);
  }
  const saved = structuredClone(saves.get(key));
  edit(saved.state);
  return JSON.stringify(saved);
}

/** The dive resumed in a context of its own, the text scaled before the page loads. */
async function openDive(browser, { locale, touch, zoom, dive, deviceScaleFactor = 1 }) {
  const save = await saveFor(browser, dive);
  const context = await browser.newContext({
    locale,
    viewport: touch ? { width: 390, height: 844 } : { width: 1280, height: 720 },
    deviceScaleFactor,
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
  for (const key of dive.keys ?? []) await press(page, key);
  return { context, page };
}

/** Resizes the page and lets the shell's trackers write the HUD's height (tests/short-landscape.spec.js). */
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

/** Opens or closes the gas page (I steps through its pages, then closes) or the instructor panel (L); false where the dive has none. */
async function setPanel(page, which, open) {
  const selector = which === 'gas page' ? '[data-gas-info]' : '.instructor-panel';
  const key = which === 'gas page' ? 'i' : 'l';
  for (let i = 0; i < 6; i += 1) {
    const shown = await page.evaluate((sel) => {
      const element = document.querySelector(sel);
      return element !== null && !element.hidden && element.getClientRects().length > 0;
    }, selector);
    if (shown === open) return true;
    await press(page, key);
  }
  return false;
}

/**
 * Waits until the shell's trackers have written what the last change asks
 * (their ResizeObservers run on the browser's own frames, not the stepped
 * ones): the shell's properties and the side's boxes the same over two of
 * the browser's frames and 50 ms, three times running.
 */
async function settle(page) {
  await page.evaluate(async () => {
    const snapshot = () => JSON.stringify([
      document.querySelector('.wreck-shell').style.cssText,
      ...['.wreck-hud', '.wreck-side', '.instructor-panel', '[data-gas-info]'].map((selector) => {
        const element = document.querySelector(selector);
        return element === null ? null : element.getBoundingClientRect().toJSON();
      }),
    ]);
    const frame = () => new Promise((resolve) => window.__realFrame(resolve));
    let last = snapshot();
    let same = 0;
    for (let i = 0; i < 60 && same < 3; i += 1) {
      await frame();
      await frame();
      await new Promise((resolve) => setTimeout(resolve, 50));
      const now = snapshot();
      same = now === last ? same + 1 : 0;
      last = now;
    }
  });
}

/**
 * Measured inside the page. `readouts`: depth, NDL, the ascent rate and the
 * gas (on a rebreather the O2 and diluent cylinders), each label and value
 * with text drawn, not cut or ellipsised, inside the screen, every clipping
 * box and the HUD panel, label and value apart, topmost at its points
 * (elementFromPoint, the warning's bar hit-tested as if it took taps), and
 * clear of every control, the chips, the topbar's name, the warning, the
 * keys line and the panels. A gas row an open page or panel takes the place
 * of (diagnostic.css, #258, #271) is not drawn and not asked for. `rule8`:
 * every control a 44 px target 8 px from every other, from the HUD panel and
 * from the status chip; the chip and the name clear of the HUD panel (it is
 * no control: #358). `fonts`: the HUD's font sizes, by element, and the
 * dive's controls' labels', by control. `labels`: each control's label size
 * and its size at 100 % (`controlLabels`, below).
 */
function inspectHud(controlLabels) {
  const readouts = [];
  const rule8 = [];
  const margins = { readout: Infinity, controls: Infinity, chipToHud: Infinity };
  const drawn = (element) => {
    if (!element || element.getClientRects().length === 0) return false;
    const r = element.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && getComputedStyle(element).visibility !== 'hidden';
  };
  const textRects = (element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
  };
  const meet = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5
    && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
  const apart = (a, b) => Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom);
  const nameOf = (element) => element.dataset.control ?? element.getAttribute('aria-label') ?? element.className;
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const hud = document.querySelector('.wreck-hud');
  const hudBox = hud.getBoundingClientRect();
  const warning = document.querySelector('.wreck-warning');

  const buttons = [...document.querySelectorAll('.wreck-shell button')].filter(drawn);
  const covers = buttons.map((b) => ({ name: nameOf(b), rects: [b.getBoundingClientRect()] }));
  for (const [name, selector] of Object.entries({
    chip: '.status-chip', speed: '.speed-chip', keys: '.controls-hint', warning: '.wreck-warning',
    instructor: '.instructor-panel', gasInfo: '[data-gas-info]', notice: '[data-persistence-notice]',
  })) {
    const element = document.querySelector(selector);
    if (drawn(element)) covers.push({ name, rects: [element.getBoundingClientRect()] });
  }
  for (const selector of ['.wreck-eyebrow', '.wreck-title']) {
    const element = document.querySelector(selector);
    if (drawn(element)) covers.push({ name: selector, rects: textRects(element) });
  }

  if (drawn(warning)) warning.style.pointerEvents = 'auto';
  try {
    for (const metric of ['depth', 'ndl', 'ascentRate', 'gas', 'oxygenCylinder', 'diluentCylinder']) {
      const row = hud.querySelector(`[data-hud-metric="${metric}"]`);
      if (row === null || row.hidden) continue;
      if (!drawn(row)) {
        if (['depth', 'ndl', 'ascentRate'].includes(metric)) readouts.push(`${metric} is not drawn`);
        continue;
      }
      const rects = {};
      for (const [what, element] of [['label', row.querySelector('dt')], ['value', row.querySelector('dd')]]) {
        rects[what] = textRects(element);
        if (rects[what].length === 0) readouts.push(`${metric} ${what} has no text drawn`);
        if (element.scrollWidth > element.clientWidth + 1) readouts.push(`${metric} ${what} is cut (${element.scrollWidth} in ${element.clientWidth})`);
        if (getComputedStyle(element).textOverflow === 'ellipsis' && element.scrollWidth > element.clientWidth) readouts.push(`${metric} ${what} ends in an ellipsis`);
        let under = false;
        for (const r of rects[what]) {
          if (r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5) readouts.push(`${metric} ${what} runs off the screen`);
          for (let box = element.parentElement; box && box !== document.body; box = box.parentElement) {
            const style = getComputedStyle(box);
            if (box !== hud && style.overflowX === 'visible' && style.overflowY === 'visible') continue;
            // The panel's 1 px border may take a glyph's overhang.
            const slack = box === hud ? 1.5 : 0.5;
            const b = box.getBoundingClientRect();
            if (r.left < b.left - slack || r.right > b.right + slack || r.top < b.top - slack || r.bottom > b.bottom + slack) {
              readouts.push(`${metric} ${what} runs out of ${box.className || box.tagName} (${Math.round(r.left)}-${Math.round(r.right)} in ${Math.round(b.left)}-${Math.round(b.right)})`);
              break;
            }
          }
          for (const cover of covers) {
            for (const c of cover.rects) {
              const gap = apart(r, c);
              if (gap < margins.readout) {
                margins.readout = gap;
                margins.readoutTo = `${metric} ${what} to ${cover.name}`;
              }
              if (meet(r, c)) readouts.push(`${metric} ${what} meets ${cover.name}`);
            }
          }
          const y = r.top + r.height / 2;
          for (const x of [r.left + 1, r.left + r.width / 2, r.right - 1]) {
            const hit = document.elementFromPoint(x, y);
            if (!under && (hit === null || !row.contains(hit))) {
              readouts.push(`${metric} ${what} is under ${hit ? (hit.className || hit.tagName) : 'nothing'}`);
              under = true;
            }
          }
        }
      }
      for (const a of rects.label ?? []) {
        for (const b of rects.value ?? []) if (meet(a, b)) readouts.push(`${metric}: the label and the value meet`);
      }
    }
  } finally {
    warning.style.pointerEvents = '';
  }

  const items = buttons.map((b) => ({ name: nameOf(b), element: b, r: b.getBoundingClientRect(), control: true }));
  items.push({ name: 'hud', element: hud, r: hudBox, control: false });
  const chip = document.querySelector('.status-chip');
  if (drawn(chip)) items.push({ name: 'chip', element: chip, r: chip.getBoundingClientRect(), control: false });
  for (const { name, element, r, control } of items) {
    if (!control) continue;
    if (r.width < 43.5 || r.height < 43.5) rule8.push(`${name} is ${Math.round(r.width)}x${Math.round(r.height)}`);
    // A tap at its centre reaches it, not a control drawn over it.
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (hit !== null && !element.contains(hit) && hit.closest('button') !== null) {
      rule8.push(`a tap on ${name} reaches ${nameOf(hit.closest('button'))}`);
    }
  }
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i];
      const b = items[j];
      if (a.element.contains(b.element) || b.element.contains(a.element)) continue;
      const gap = apart(a.r, b.r);
      if (!a.control && !b.control) {
        margins.chipToHud = Math.min(margins.chipToHud, gap);
        if (gap < 0) rule8.push('the chip meets the HUD panel');
      } else {
        margins.controls = Math.min(margins.controls, gap);
        if (gap < 7.9) rule8.push(`${a.name} and ${b.name} are ${Math.round(gap)} px apart`);
      }
    }
  }
  for (const selector of ['.wreck-eyebrow', '.wreck-title']) {
    const element = document.querySelector(selector);
    if (!drawn(element)) continue;
    for (const r of textRects(element)) if (meet(r, hudBox)) rule8.push(`${selector} meets the HUD panel`);
  }

  const fonts = {};
  // The HUD's text, and the dive screen's own around it: the topbar's name
  // and chips and the keys' line (held at 130 % with the HUD).
  for (const element of document.querySelectorAll('.wreck-hud dt, .wreck-hud dd, .wreck-warning, [data-gas-info] *, .wreck-eyebrow, .wreck-title, .status-chip, .speed-chip, .controls-hint')) {
    if (!drawn(element)) continue;
    const row = element.closest('[data-hud-metric]');
    const key = row ? `${row.dataset.hudMetric} ${element.tagName}` : `${element.className || element.tagName}`;
    if (!(key in fonts)) fonts[key] = Number.parseFloat(getComputedStyle(element).fontSize);
  }
  const labels = [];
  for (const [selector, rem] of Object.entries(controlLabels)) {
    for (const element of document.querySelectorAll(`.wreck-shell ${selector}`)) {
      if (!drawn(element)) continue;
      const size = Number.parseFloat(getComputedStyle(element).fontSize);
      fonts[`${nameOf(element)} label`] = size;
      labels.push({ name: nameOf(element), size, at100: rem * 16 });
    }
  }
  return { readouts, rule8, margins, fonts, labels };
}

const PHONES = [
  { name: '390x844', width: 390, height: 844 },
  { name: '360x640', width: 360, height: 640 },
  { name: '844x390', width: 844, height: 390 },
  { name: '667x375', width: 667, height: 375 },
  // The shortest phones held sideways (#256 supports 844x390 down to 568x320).
  { name: '640x360', width: 640, height: 360 },
  { name: '568x320', width: 568, height: 320 },
];
/** The smallest phones upright, where a rebreather's HUD, Learn and the setpoint buttons take the whole height. */
const SMALL_PHONES = [
  { name: '320x568', width: 320, height: 568 },
  { name: '340x640', width: 340, height: 640 },
  { name: '375x553', width: 375, height: 553 },
];
/**
 * The warning's font size at 100 % (0.8rem, src/app/diagnostic.css). On the
 * smallest phones upright the topbar's text and the button labels keep it
 * under larger text, but the warning, the dive computer's (#232), grows at
 * least to 115 % (owner, 2026-12-09).
 */
const WARNING_AT_100 = 0.8 * 16;
/**
 * The dive's controls, by their labels' sizes at 100 % in rem
 * (src/app/diagnostic.css): the D-pad, the torch and fast-forward, the
 * topbar's round buttons and Learn, the cylinder and setpoint buttons. Their
 * labels grow with the text to 130 % and keep that size above it; on the
 * smallest phones, upright or held sideways (HELD), they keep their 100 %
 * size (owner, 2026-12-09).
 */
const CONTROL_LABELS = {
  '.wreck-controls button': 1.25,
  '.audio-control': 1,
  '.gas-info-control': 1,
  '.instructor-control': 1,
  '.help-control': 1,
  '.wreck-tank': 1.05,
  '.wreck-ccr button': 0.95,
};
/** Where the dive's control labels keep their 100 % size under larger text. */
const HELD = new Set([...SMALL_PHONES.map((size) => size.name), '568x320']);
const DESKTOP = [{ name: '1280x720', width: 1280, height: 720 }];
/**
 * Windows where the title's 3vw lies between its bounds (21.6 and 32 px at
 * 100 %, src/app/diagnostic.css), so its size follows the width: 24 px at
 * 800 and 30.72 px at 1024.
 */
const MID_DESKTOP = [
  { name: '800x720', width: 800, height: 720 },
  { name: '1024x768', width: 1024, height: 768 },
];
const PANELS = ['plain', 'gas page', 'instructor panel'];

/** Every size and panel of one dive at one zoom: what is wrong, the least margins, and the HUD's font sizes by size and panel. */
async function survey(browser, { locale, touch, zoom, dive, small = false, upright = true, mid = false }) {
  const { context, page } = await openDive(browser, { locale, touch, zoom, dive });
  const found = { readouts: [], rule8: [], fonts: {} };
  const margins = { readout: Infinity, controls: Infinity, chipToHud: Infinity };
  try {
    const phones = [...PHONES, ...(small ? SMALL_PHONES : [])].filter((size) => upright || size.width > size.height);
    for (const size of touch ? phones : [...DESKTOP, ...(mid ? MID_DESKTOP : [])]) {
      await stage(page, size);
      for (const panel of PANELS) {
        if (panel !== 'plain' && !(await setPanel(page, panel, true))) continue;
        const at = `${size.name}, ${panel}`;
        await settle(page);
        const result = await page.evaluate(inspectHud, CONTROL_LABELS);
        found.readouts.push(...result.readouts.map((p) => `${at}: ${p}`));
        found.rule8.push(...result.rule8.map((p) => `${at}: ${p}`));
        for (const key of ['readout', 'controls', 'chipToHud']) {
          if (result.margins[key] < margins[key]) {
            margins[key] = result.margins[key];
            if (key === 'readout') margins.readoutTo = `${at}, ${result.margins.readoutTo}`;
          }
        }
        for (const [key, value] of Object.entries(result.fonts)) found.fonts[`${at}, ${key}`] = value;
        const warning = result.fonts['wreck-warning'];
        if (SMALL_PHONES.includes(size) && warning !== undefined && zoom.scale > 1 && warning < WARNING_AT_100 * Math.min(zoom.scale, 1.15) - 0.05) {
          found.readouts.push(`${at}: the warning is ${warning} px, under ${Math.round(Math.min(zoom.scale, 1.15) * 100)} % of its ${WARNING_AT_100} px`);
        }
        if (zoom.scale > 1 && HELD.has(size.name)) {
          for (const { name, size: px, at100 } of result.labels) {
            if (Math.abs(px - at100) > 0.05) found.rule8.push(`${at}: ${name}'s label is ${px} px, not its ${at100} px at 100 %`);
          }
        }
        if (panel !== 'plain') await setPanel(page, panel, false);
      }
    }
  } finally {
    await context.close();
  }
  return { ...found, margins };
}

/** The least margins, noted on the test and printed (CI's are the Linux runner's, docs/decisions.md rule 8). */
function logMargins(label, margins) {
  const px = (value) => (Number.isFinite(value) ? `${value.toFixed(1)} px` : '-');
  const line = `readout to the nearest control, chip, name, warning, keys line or panel ${px(margins.readout)} (${margins.readoutTo ?? '-'}); control to control, HUD or chip ${px(margins.controls)}; chip to HUD ${px(margins.chipToHud)}`;
  test.info().annotations.push({ type: `#169 margins ${label}`, description: line });
  console.log(`#169 margins [${test.info().project.name}] ${label}: ${line}`);
}

const zoomName = ({ model, scale }) => `${model} ${Math.round(scale * 100)} %`;
const text = (scale) => ({ model: 'text', scale });
const root = (scale) => ({ model: 'root', scale });

/**
 * Up to 130 %: the readouts whole and uncovered and rule 8, the dive's
 * control labels at their 100 % size where they are held. In Chromium every
 * dive on the phones in English at 100, 115 and 130 % text and 130 % root,
 * the rebreathers also on the smallest phones upright, the desktop for four
 * cylinders and the low O2 cylinder, and German for the latter (the HUD's
 * labels are English, #232; the topbar's are not); in Firefox and WebKit the
 * low O2 cylinder and the bailout on the phones. The bailout at 130 % root
 * is looked at held sideways only: upright, at 360x640 and 340x640, its HUD
 * runs under the D-pad, on main as here (deferred to #367).
 */
const UP_TO_130 = [
  ...['rec', 'tec', 'ccr', 'ccrO2', 'ccrBail'].flatMap((dive) => {
    const rebreather = dive.startsWith('ccr');
    const everyEngine = dive === 'ccrO2' || dive === 'ccrBail';
    return [text(1), text(1.15), text(1.3), root(1.3)].map((zoom) => ({
      locale: 'en-GB', touch: true, dive, zoom, small: rebreather, upright: !(dive === 'ccrBail' && zoom.model === 'root'), everyEngine: everyEngine && zoom.scale === 1.3,
    }));
  }),
  ...['tec', 'ccrO2'].flatMap((dive) => [text(1.3), root(1.3)].map((zoom) => ({ locale: 'en-GB', touch: false, dive, zoom }))),
  ...[text(1.3), root(1.3)].map((zoom) => ({ locale: 'de-DE', touch: true, dive: 'ccrO2', zoom, small: true })),
];

for (const { locale, touch, dive, zoom, small, upright = true, everyEngine } of UP_TO_130) {
  const label = `${dive}, ${locale}, ${touch ? (upright ? 'phones' : 'phones held sideways') : 'desktop'}, ${zoomName(zoom)}`;
  test(`up to 130 %: the HUD's readouts are whole and uncovered, and the controls 8 px apart (${label})`, async ({ browser, browserName }) => {
    test.skip(!everyEngine && browserName !== 'chromium', 'the full matrix runs in Chromium');
    test.setTimeout(120_000);
    const found = await survey(browser, { locale, touch, zoom, dive: DIVES[dive], small, upright });
    logMargins(label, found.margins);
    expect(found.readouts, found.readouts.join('\n')).toEqual([]);
    expect(found.rule8, found.rule8.join('\n')).toEqual([]);
  });
}

/**
 * Above 130 %: the HUD's font sizes are those it has at 130 % (within
 * 0.5 px), and the readouts stay whole and uncovered, in both models; in the
 * text model, Android's, rule 8 holds too (the dive's buttons' labels are
 * held at 130 % with the HUD; their sizes are among the fonts compared). In
 * Chromium four cylinders, the bailout and the low O2 cylinder on the
 * phones, the latter two also on the smallest and the last on the desktop,
 * there also at 800x720 and 1024x768, where the title's size follows the
 * window's width; in Firefox and WebKit the low O2 cylinder on the phones in
 * the text model.
 */
const ABOVE_130 = [
  { dive: 'ccrO2', touch: true, model: 'text', scales: [1.5, 2], small: true, everyEngine: true },
  { dive: 'ccrBail', touch: true, model: 'text', scales: [2], small: true },
  { dive: 'ccrO2', touch: true, model: 'root', scales: [1.5, 2], small: true },
  { dive: 'tec', touch: true, model: 'text', scales: [2] },
  { dive: 'ccrO2', touch: false, model: 'text', scales: [1.5, 2], mid: true },
  { dive: 'ccrO2', touch: false, model: 'root', scales: [1.5, 2], mid: true },
];

for (const { dive, touch, model, scales, small = false, mid = false, everyEngine } of ABOVE_130) {
  const label = `${dive}, ${touch ? 'phones' : 'desktop'}, ${model} model`;
  test(`above 130 %: the HUD keeps its size at 130 % and its readouts stay whole and uncovered (${label})`, async ({ browser, browserName }) => {
    test.skip(!everyEngine && browserName !== 'chromium', 'the full matrix runs in Chromium');
    test.setTimeout(mid ? 240_000 : 150_000);
    const at130 = await survey(browser, { locale: 'en-GB', touch, zoom: { model, scale: 1.3 }, dive: DIVES[dive], small, mid });
    expect(Object.keys(at130.fonts).length).toBeGreaterThan(0);
    const problems = [];
    for (const scale of scales) {
      const zoom = { model, scale };
      const found = await survey(browser, { locale: 'en-GB', touch, zoom, dive: DIVES[dive], small, mid });
      logMargins(`${label}, ${zoomName(zoom)}`, found.margins);
      problems.push(...found.readouts.map((p) => `${zoomName(zoom)}, ${p}`));
      if (model === 'text') problems.push(...found.rule8.map((p) => `${zoomName(zoom)}, ${p}`));
      for (const [key, size] of Object.entries(found.fonts)) {
        const capped = at130.fonts[key];
        if (capped !== undefined && Math.abs(size - capped) > 0.5) {
          problems.push(`${zoomName(zoom)}, ${key}: ${size} px, ${capped} px at 130 %`);
        }
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });
}

/**
 * A browser's page zoom is not text scaling (owner, 2026-12-09): the web
 * build reaches 200 % through it, so it must not set off the cap. Zoom
 * scales CSS px, the root font size, the probe and the canvas alike: at
 * 200 % a 1280x720 window lays the page out in a 640x360 CSS viewport at
 * twice the device pixels, which is what this case opens. The probe reads
 * 1 there, no factor is written, and every HUD font size is the one it has
 * at 100 % in a 640x360 viewport.
 */
test('page zoom does not set off the cap: 200 % of 1280x720 draws the HUD as 100 % does at 640x360', async ({ browser }) => {
  test.setTimeout(90_000);
  const zoomedOut = { width: 640, height: 360 };
  const look = async (deviceScaleFactor) => {
    const { context, page } = await openDive(browser, { locale: 'en-GB', touch: false, zoom: text(1), dive: DIVES.ccrO2, deviceScaleFactor });
    try {
      await stage(page, zoomedOut);
      await settle(page);
      return await page.evaluate(() => {
        const shell = document.querySelector('.wreck-shell');
        const style = getComputedStyle(shell);
        const fonts = {};
        for (const element of document.querySelectorAll('.wreck-hud dt, .wreck-hud dd, .wreck-warning, .wreck-title, .status-chip')) {
          if (element.getClientRects().length === 0) continue;
          const row = element.closest('[data-hud-metric]');
          fonts[row ? `${row.dataset.hudMetric} ${element.tagName}` : element.className] = getComputedStyle(element).fontSize;
        }
        return {
          ratio: window.devicePixelRatio,
          factors: ['--hud-font-factor', '--hud-width-factor', '--hud-viewport-factor', '--wreck-text-hold', '--wreck-text-viewport-hold'].map((name) => style.getPropertyValue(name).trim()).join(''),
          largerText: shell.hasAttribute('data-larger-text'),
          fonts,
        };
      });
    } finally {
      await context.close();
    }
  };
  const plain = await look(1);
  const zoomed = await look(2);
  expect(zoomed.ratio).toBe(2);
  expect(zoomed.factors).toBe('');
  expect(zoomed.largerText).toBe(false);
  expect(Object.keys(plain.fonts).length).toBeGreaterThan(4);
  expect(zoomed.fonts).toEqual(plain.fonts);
});
