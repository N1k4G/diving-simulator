const { expect, test } = require('./helpers/pinned-seed.cjs');
const { descendTo, openWithClearedStorage } = require('./helpers/start-dive.cjs');

// The dive's top bar on a phone (#358): the eyebrow and the title ("MV
// Northstar") are read whole, not cut with an ellipsis, and nothing is drawn
// over them. The status chip stood in the buttons' row and left the name 89 px
// of 140 at 390 px and 20 px at 320 px (with I, Help and mute); it is the
// simulation-only status (USE-BOUNDARY-001), so it stays drawn, under the name.
// "Over" is measured twice: the text's own rectangles against every other
// control's box, and elementFromPoint at points on the text, which sees what
// is painted there, as the topbar's own text takes no pointer events.

const SIZES = [
  { width: 320, height: 568 },
  { width: 360, height: 640 },
  { width: 390, height: 844 },
  { width: 412, height: 915 },
  { width: 844, height: 390 },
  { width: 568, height: 320 },
];

const widerFonts = (page) => page.addStyleTag({
  content: ':root, body, .wreck-shell { font-family: Verdana, "DejaVu Sans", sans-serif !important; }',
});

function inspectTopbar(fast) {
  const problems = [];
  // The least distance of each chip to a button and to the HUD panel, for the log (rule 8: measured, not assumed).
  const margins = { toButton: Infinity, toHud: Infinity };
  // The indicator is shown as the dive's fast-forward shows it, without the stop that offers it.
  document.querySelector('[data-fast-forward-indicator]').hidden = !fast;
  const identity = document.querySelector('.wreck-identity').getBoundingClientRect();
  const hud = document.querySelector('.wreck-hud').getBoundingClientRect();
  const others = [...document.querySelectorAll('.topbar-actions button, .status-chip, .speed-chip')]
    .filter((el) => el.getClientRects().length > 0);
  const portrait = window.matchMedia('(orientation: portrait)').matches;
  for (const sel of ['.wreck-eyebrow', '.wreck-title']) {
    const el = document.querySelector(sel);
    // While fast-forward shows on a narrow phone the eyebrow is visually hidden and still announced.
    if (sel === '.wreck-eyebrow' && el.getBoundingClientRect().width <= 1 && document.querySelector('.speed-chip:not([hidden])')) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const own = el.getBoundingClientRect();
    const clipped = getComputedStyle(el).overflow !== 'visible';
    // Text a box clips is not painted, so it cannot be under anything.
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => (clipped
      ? { left: Math.max(r.left, own.left), right: Math.min(r.right, own.right), top: r.top, bottom: r.bottom }
      : r)).filter((r) => r.right > r.left);
    if (rects.length === 0) problems.push(`${sel} has no text on screen`);
    const style = getComputedStyle(el);
    if (el.scrollWidth > el.clientWidth + 1) problems.push(`${sel} is wider than its box (${el.scrollWidth} in ${el.clientWidth})`);
    if (style.textOverflow === 'ellipsis' && portrait) problems.push(`${sel} ends in an ellipsis`);
    for (const r of rects) {
      if (r.right > identity.right + 0.5 || r.left < identity.left - 0.5) {
        problems.push(`${sel} text runs outside the name's column (${Math.round(r.left)}-${Math.round(r.right)} in ${Math.round(identity.left)}-${Math.round(identity.right)})`);
      }
      for (const other of others) {
        const b = other.getBoundingClientRect();
        const w = Math.min(r.right, b.right) - Math.max(r.left, b.left);
        const h = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top);
        if (w > 0.5 && h > 0.5) problems.push(`${sel} text meets ${other.className || other.tagName} by ${Math.round(w)}x${Math.round(h)}`);
      }
      if (portrait && r.bottom > hud.top - 0.5 && r.right > hud.left && r.left < hud.right) problems.push(`${sel} text meets the HUD panel`);
      for (let x = r.left + 1; x < r.right; x += 3) {
        for (let y = r.top + 1; y < r.bottom; y += 3) {
          const hit = document.elementFromPoint(x, y);
          const cover = hit && hit.closest('button, .status-chip, .speed-chip, .wreck-hud');
          if (cover) { problems.push(`${sel} text has ${cover.className || cover.tagName} painted over it at ${Math.round(x)},${Math.round(y)}`); y = r.bottom; x = r.right; }
        }
      }
    }
  }
  const chip = document.querySelector('.status-chip');
  const c = chip.getBoundingClientRect();
  if (!chip.textContent.trim() || c.width === 0) problems.push('the status chip is not drawn');
  if (c.left < 0 || c.right > window.innerWidth) problems.push('the status chip leaves the screen');
  for (const chipEl of [chip, ...document.querySelectorAll('.speed-chip:not([hidden])')]) {
    const k = chipEl.getBoundingClientRect();
    if (portrait && k.right > hud.left && k.left < hud.right) margins.toHud = Math.min(margins.toHud, hud.top - k.bottom);
    if (portrait && k.bottom > hud.top - 0.5 && k.right > hud.left && k.left < hud.right) problems.push(`${chipEl.className} meets the HUD panel`);
    for (const button of document.querySelectorAll('.topbar-actions button')) {
      if (!button.getClientRects().length) continue;
      const bb = button.getBoundingClientRect();
      const apart = Math.max(bb.left - k.right, k.left - bb.right, bb.top - k.bottom, k.top - bb.bottom);
      margins.toButton = Math.min(margins.toButton, apart);
      if (apart < 7.9) problems.push(`${chipEl.className} is ${Math.round(apart)} px from ${button.getAttribute('aria-label')}`);
    }
  }
  for (const button of [...document.querySelectorAll('.topbar-actions button')].filter((el) => el.getClientRects().length > 0)) {
    const b = button.getBoundingClientRect();
    if (b.width < 43.5 || b.height < 43.5) problems.push(`a topbar button is ${Math.round(b.width)}x${Math.round(b.height)}`);
  }
  return { problems, margins };
}

for (const locale of ['en', 'de']) {
  for (const mode of ['rec', 'tec', 'ccr']) {
    test.describe(`the dive's name and status on a phone, ${locale}, ${mode}`, () => {
      test.use({ locale, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

      test('the eyebrow and the title are whole and nothing is over them', async ({ page }) => {
        await openWithClearedStorage(page);
        await page.evaluate(() => window.localStorage.setItem('diveSim_hintsDone', '1'));
        await page.reload();
        await page.locator('[data-accept-safety]').click();
        await page.locator(`[data-setup-group=mode] [data-setup-option=${mode}]`).check();
        await page.locator('[data-start-dive]').click();
        await page.locator('[data-renderer=pixi] canvas').waitFor();
        await descendTo(page, 2);

        const problems = [];
        const log = [];
        // At normal speed, and then with the clock ten times faster, whose badge stands in the same band;
        // and in the page's own fonts, then in wider ones (the Linux runner's DejaVu is wider than win32's).
        for (const fonts of ['own', 'wider']) {
          if (fonts === 'wider') await widerFonts(page);
          for (const fast of [false, true]) {
            for (const size of SIZES) {
              await page.setViewportSize(size);
              await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
              const at = `${size.width}x${size.height}${fast ? ' fast-forward' : ''}, ${fonts} fonts`;
              const found = await page.evaluate(inspectTopbar, fast);
              for (const problem of found.problems) problems.push(`${at}: ${problem}`);
              const m = found.margins;
              log.push(`${at}: chip to a button ${Number.isFinite(m.toButton) ? m.toButton.toFixed(1) : '-'} px, to the HUD panel ${Number.isFinite(m.toHud) ? m.toHud.toFixed(1) : '-'} px`);
            }
          }
        }
        // The margins this run measured, for the record in docs/decisions.md (CI gives the Linux ones).
        test.info().annotations.push({ type: `margins ${locale} ${mode}`, description: log.join('\n') });
        console.log(`#358 margins ${locale} ${mode}\n${log.join('\n')}`);
        expect(problems, problems.join('\n')).toEqual([]);
      });
    });
  }
}
