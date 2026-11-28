// Keeps the focused control wholly inside a scrolling panel (#317).
//
// A browser scrolls a newly focused element into view, but not the same way
// everywhere: Chromium and WebKit scroll when any part of it is clipped,
// Firefox only when none of it is in view. On the setup screen at 667×375,
// Shift+Tab left a preset in Firefox with about 8 of its 44 px under the panel's
// top edge. This scrolls the panel the rest of the way, by the least that
// brings the control inside its visible box, as `block: "nearest"` does.
//
// The check waits for the next frame, so the browser's own scroll has run
// first: WebKit scrolls after `focusin` is dispatched, and centres the
// control, where a check made during the event found it out of view and
// pinned it to the panel's edge instead. A control the browser has already
// brought wholly into view is left where it is, so nothing moves in the
// engines that scrolled already.

/** Scrolls `panel`, in the frame after each focus inside it, until the
 *  focused element lies wholly within the panel's visible box. */
export function keepFocusInView(panel: HTMLElement): void {
  let pending = false;
  panel.addEventListener("focusin", () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      const target = document.activeElement;
      if (!(target instanceof Element) || target === panel || !panel.contains(target)) return;
      const box = panel.getBoundingClientRect();
      const top = box.top + panel.clientTop;
      const bottom = top + panel.clientHeight;
      const rect = target.getBoundingClientRect();
      if (rect.top >= top && rect.bottom <= bottom) return;
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  });
}
