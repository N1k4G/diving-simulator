// Large-text emulation for the text-scaling specs (#169).
//
// Two models, because the platforms the client ships on scale text two ways:
//
//   model 'text' (the primary one). Android's WebView, which is what the
//   Capacitor shell runs in, applies the system font scale as a text zoom:
//   AwSettings sets mTextSizePercent = fontScale * 100, and the renderer
//   multiplies every font size AFTER the CSS values are computed. Lengths in
//   rem or px do not grow with it, so a box sized in rem stays the size it was
//   while the text inside it gets larger. The emulation does the same: each
//   `font-size` declaration in the page's style sheets becomes
//   `calc((original) * scale)`, the body's size becomes `1rem * scale`, and the
//   form controls' UA default of 13.333px is scaled likewise. rem and px
//   lengths are left alone.
//
//   model 'root'. Chrome on Android and a desktop browser with a larger
//   default font size scale the root font size, so a rem box grows with its
//   text. The emulation sets the root's font-size to `scale * 100%`. It is
//   the milder model for this client, whose layout is largely in rem, and the
//   secondary one here.
//
// Install it before the page loads, on the page or context under test:
//   await textZoom(page, 2, { model: 'text' });
// A scale of 1 installs nothing.

function installTextZoom({ model, scale }) {
  if (scale === 1) return;
  const apply = () => {
    if (model === 'root') {
      document.documentElement.style.fontSize = `${scale * 100}%`;
      return;
    }
    const walk = (rules) => {
      for (const rule of rules) {
        if (rule.cssRules && !rule.style) {
          walk(rule.cssRules);
        } else if (rule.style && !rule.zoomed) {
          const value = rule.style.getPropertyValue('font-size');
          if (value && !/inherit|initial|unset/.test(value)) {
            rule.style.setProperty(
              'font-size',
              `calc((${value}) * ${scale})`,
              rule.style.getPropertyPriority('font-size'),
            );
          }
          rule.zoomed = true;
        }
      }
    };
    for (const sheet of document.styleSheets) {
      // Not the defaults below: they are already scaled, and the load event
      // runs this a second time.
      if (sheet.ownerNode && sheet.ownerNode.id === 'text-zoom-defaults') continue;
      try {
        walk(sheet.cssRules);
      } catch {
        // A cross-origin sheet cannot be read; the client has none.
      }
    }
    if (!document.getElementById('text-zoom-defaults')) {
      const style = document.createElement('style');
      style.id = 'text-zoom-defaults';
      style.textContent = `body { font-size: calc(1rem * ${scale}); }
button, input, select, textarea { font-size: calc(13.3333px * ${scale}); }`;
      document.head.prepend(style);
    }
  };
  const run = () => apply();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
  window.addEventListener('load', run);
}

/** `scale` is a multiplier (1.5 is 150 %); `model` is 'text' (default) or 'root'. */
async function textZoom(page, scale, { model = 'text' } = {}) {
  if (model !== 'text' && model !== 'root') throw new Error(`unknown text-zoom model: ${model}`);
  await page.addInitScript(installTextZoom, { model, scale });
}

module.exports = { textZoom };
