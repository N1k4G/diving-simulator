// The checks of the text-scaling specs (#169, #365): one screen measured inside
// the page for sideways scroll, cut or ellipsised text, text outside its
// screen, targets under 44 px or closer than 8 px, and a stepper's value
// meeting its buttons; and the screen's primary action reachable.
//
// tests/text-scaling.spec.js holds the safety gate and the setup to them,
// tests/result-text-scaling.spec.js the post-dive, game-over, help and
// unavailable-site screens.

/**
 * Measured inside the page. Returns `problems`, one string per problem found
 * in `screen`, and `margins`, how far the closest case stayed from each limit:
 * the smallest target side less 44 px, the smallest gap between two targets
 * less 8 px, and the least room between any line of text and the screen's
 * sides.
 */
function inspectScreen(screenSelector) {
  const problems = [];
  const margins = { targetPx: Infinity, gapPx: Infinity, textEdgePx: Infinity };
  const screen = document.querySelector(screenSelector);
  if (!screen) return { problems: [`${screenSelector} is not on screen`], margins };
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
    margins.textEdgePx = Math.min(margins.textEdgePx, screenRect.right - r.right, r.left - screenRect.left);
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
    margins.targetPx = Math.min(margins.targetPx, r.width - 44, r.height - 44);
    if (r.width < 43.5 || r.height < 43.5) problems.push(`${name(box)} is a ${Math.round(r.width)}x${Math.round(r.height)} target`);
  }
  for (let i = 0; i < targets.length; i += 1) {
    for (let j = i + 1; j < targets.length; j += 1) {
      const a = targets[i];
      const b = targets[j];
      if (a.box.contains(b.box) || b.box.contains(a.box)) continue;
      const gap = Math.max(a.r.left - b.r.right, b.r.left - a.r.right, a.r.top - b.r.bottom, b.r.top - a.r.bottom);
      margins.gapPx = Math.min(margins.gapPx, gap - 8);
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
  return { problems, margins };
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

/**
 * Text that meets other text (#365): two elements' lines overlapping by more
 * than a pixel each way, neither element inside the other. The result
 * screens' probe at 200 % saw lines run into each other there.
 */
function textOverlaps(screenSelector) {
  const screen = document.querySelector(screenSelector);
  if (!screen) return [];
  const lines = [];
  for (const el of screen.querySelectorAll('*')) {
    if (!el.getClientRects().length || el.closest('[hidden]')) continue;
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    // A line's box, not its font's: a line height under the font's own (the
    // headings' 1) leaves the ascent and descent above and below the line,
    // where they lie over the next line's without any ink meeting.
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => {
      const spill = Number.isFinite(lineHeight) && r.height > lineHeight ? (r.height - lineHeight) / 2 : 0;
      return { left: r.left, right: r.right, top: r.top + spill, bottom: r.bottom - spill };
    });
    lines.push({ el, rects });
  }
  const name = (el) => `${el.tagName.toLowerCase()} "${(el.textContent || '').trim().slice(0, 24)}"`;
  const problems = [];
  for (let i = 0; i < lines.length; i += 1) {
    for (let j = i + 1; j < lines.length; j += 1) {
      const a = lines[i];
      const b = lines[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const meet = a.rects.some((ra) => b.rects.some((rb) =>
        Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left) > 1
        && Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top) > 1));
      if (meet) problems.push(`${name(a.el)} meets ${name(b.el)}`);
    }
  }
  return problems;
}

async function settle(page) {
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }));
}

/**
 * Runs the checks on `screen` and adds what fails to `problems`, labelled.
 * With `margins`, the closest case of each limit is kept in it as well; with
 * `overlap`, text meeting other text is a problem too.
 */
async function check(page, problems, label, screen, primary, { margins, overlap } = {}) {
  await settle(page);
  const found = await page.evaluate(inspectScreen, screen);
  for (const problem of found.problems) problems.push(`${label}: ${problem}`);
  if (overlap) {
    for (const problem of await page.evaluate(textOverlaps, screen)) problems.push(`${label}: ${problem}`);
  }
  if (margins) {
    for (const [key, value] of Object.entries(found.margins)) {
      if (value < (margins[key]?.value ?? Infinity)) margins[key] = { value, where: label };
    }
  }
  if (primary) {
    const reach = await page.evaluate(primaryReachable, primary);
    if (reach) problems.push(`${label}: ${reach}`);
  }
}

module.exports = { check };
