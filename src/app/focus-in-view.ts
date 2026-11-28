// Keeps the focused control wholly inside a scrolling panel (#317).
//
// A browser scrolls a newly focused element into view, but not the same way
// everywhere: Chromium and WebKit scroll when any part of it is clipped,
// Firefox only when none of it is in view. On the setup screen at 667×375,
// Shift+Tab left a preset in Firefox with 8 of its 44 px under the panel's
// top edge. This scrolls the panel the rest of the way, by the least that
// brings the control inside its visible box, as `block: "nearest"` does; a
// control already inside it is left where it is, so nothing moves in the
// engines that scrolled already.

/** Scrolls `panel` on each focus inside it until the focused element lies
 *  wholly within the panel's visible box. */
export function keepFocusInView(panel: HTMLElement): void {
  panel.addEventListener("focusin", (event) => {
    const target = event.target;
    if (!(target instanceof Element) || target === panel) return;
    const box = panel.getBoundingClientRect();
    const top = box.top + panel.clientTop;
    const bottom = top + panel.clientHeight;
    const rect = target.getBoundingClientRect();
    if (rect.top >= top && rect.bottom <= bottom) return;
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
}
