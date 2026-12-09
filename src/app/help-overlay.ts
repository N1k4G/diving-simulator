// The help overlay (#160): legacy's H / ? overlay (src/state.js showHtmlHelp)
// as a modal dialog over the stage.
//
// - H, ? and Escape close it, as legacy's keydown handler; so do its Close
//   button and a tap outside it.
// - While open it takes the key presses: none but Escape reaches the dive or
//   the screen behind it (docs/decisions.md, deliberate departures). Escape
//   still reaches the gas information, which legacy's Escape closes too.
// - It scrolls on its own and the page behind it not at all, the case #120
//   fixed in legacy (the stylesheet's overscroll-behavior and scroll lock).
// - It is announced once, as a dialog named by its heading when focus moves
//   into it; nothing in it is a live region (#138).
// - Legacy's "Don't show hints again" sits at its foot while the onboarding
//   hints are on: the button stops them (#38) and goes, and focus returns to
//   Close.
import { translate, type MessageKey, type SupportedLocale } from "./i18n/catalog";
import { element } from "./game-over";
import { helpSections, type HelpContext, type HelpRow } from "./help-content";

export interface HelpOverlayOptions {
  readonly locale: SupportedLocale;
  /** What the overlay describes, read when it opens. */
  readonly context: () => HelpContext;
  readonly onOpen?: (context: Readonly<HelpContext>) => void;
  readonly onClose?: () => void;
  /** The onboarding hints' opt-out (#160); without it there is no button. */
  readonly hints?: { dismissed(): boolean; dismiss(): void };
}

export interface HelpOverlay {
  open(): void;
  /** It is open. */
  readonly isOpen: boolean;
  /** Closes it as its Close button does (#296: the platform's back). */
  close(): void;
  /** Closes it without onClose, and removes it and its key. */
  destroy(): void;
}

/** H or ?, unmodified but for Shift, which ? takes on most layouts. */
function isHelpKey(event: KeyboardEvent): boolean {
  return !event.ctrlKey && !event.metaKey && !event.altKey && ["h", "H", "?"].includes(event.key);
}

/** Legacy's touch-dive-help. `compact` shows the ? alone and names it in its label. */
export function createHelpButton(locale: SupportedLocale, className: string, compact: boolean): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.dataset.helpOpen = "true";
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-keyshortcuts", "H");
  button.textContent = translate(locale, compact ? "help.symbol" : "help.open");
  if (compact) {
    button.setAttribute("aria-label", translate(locale, "help.open"));
  }
  return button;
}

/** Builds the overlay into the document and binds H and ? to open it. */
export function createHelpOverlay(options: Readonly<HelpOverlayOptions>): HelpOverlay {
  const t = (key: MessageKey) => translate(options.locale, key);
  const dialog = document.createElement("dialog");
  dialog.className = "help-overlay";
  dialog.dataset.helpOverlay = "true";
  dialog.setAttribute("aria-labelledby", "help-heading");
  const header = document.createElement("div");
  header.className = "help-header";
  const heading = element("h2", "", t("help.heading"));
  heading.id = "help-heading";
  const closeButton = element("button", "help-close", t("help.close"));
  closeButton.type = "button";
  closeButton.dataset.helpClose = "true";
  header.append(heading, closeButton);
  const body = document.createElement("div");
  dialog.append(header, body);
  document.body.append(dialog);

  let open = false;
  let returnFocus: HTMLElement | null = null;

  // A word longer than its table column breaks only where the table would
  // otherwise run out of the dialog sideways, as under large text on a phone
  // (#365); where it fits, the table is laid out as it always was. Measured
  // as it opens and as the window changes size while it is open.
  const fitTable = () => {
    delete dialog.dataset.tight;
    if (dialog.scrollWidth > dialog.clientWidth) {
      dialog.dataset.tight = "true";
    }
  };

  const close = (notify: boolean) => {
    if (!open) {
      return;
    }
    open = false;
    window.removeEventListener("keydown", takeKey, true);
    window.removeEventListener("keyup", takeKey, true);
    window.removeEventListener("resize", fitTable);
    dialog.close();
    if (notify) {
      options.onClose?.();
    }
    if (returnFocus?.isConnected) {
      returnFocus.focus();
    }
    returnFocus = null;
  };

  // A key press, in the window's capture phase, before every other key
  // handler of the page. stopPropagation() keeps it from the dive and the
  // screens; its default action is left alone, so Tab moves focus, Enter
  // presses the focused button and the arrows and Page Up/Down scroll the
  // dialog. Key releases pass, so a key let go here is let go in the dive,
  // as legacy's keyup always clears its key.
  function takeKey(event: KeyboardEvent): void {
    // Space pages the dialog down and Shift+Space up, as on a page. It never
    // presses the focused Close, which a button does on Space's release, and
    // legacy's Space does not close its help either.
    if (event.key === " ") {
      event.preventDefault();
      if (event.type === "keydown") {
        event.stopPropagation();
        dialog.scrollBy(0, (event.shiftKey ? -0.875 : 0.875) * dialog.clientHeight);
      }
      return;
    }
    if (event.type === "keyup") {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
      return;
    }
    event.stopPropagation();
    if (isHelpKey(event) && !event.repeat) {
      event.preventDefault();
      close(true);
    }
  }

  const show = () => {
    if (open || !dialog.isConnected) {
      return;
    }
    const context = options.context();
    body.replaceChildren(...buildBody(context, t));
    const hints = options.hints;
    if (hints && !hints.dismissed()) {
      const dismiss = element("button", "help-close help-dismiss-hints", t("hint.dismiss"));
      dismiss.type = "button";
      dismiss.dataset.hintDismiss = "true";
      dismiss.addEventListener("click", () => {
        hints.dismiss();
        dismiss.remove();
        closeButton.focus();
      });
      body.append(dismiss);
    }
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    open = true;
    window.addEventListener("keydown", takeKey, true);
    window.addEventListener("keyup", takeKey, true);
    options.onOpen?.(context);
    dialog.showModal();
    fitTable();
    window.addEventListener("resize", fitTable);
    dialog.scrollTop = 0;
    closeButton.focus();
  };

  closeButton.addEventListener("click", () => close(true));
  // A press on the backdrop is a click on the dialog itself, outside its box.
  dialog.addEventListener("click", (event) => {
    const box = dialog.getBoundingClientRect();
    const outside =
      event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
    if (event.target === dialog && outside) {
      close(true);
    }
  });
  // A close request that is not a key, such as Android's back gesture.
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close(true);
  });
  const openOnKey = (event: KeyboardEvent) => {
    if (!open && !event.repeat && isHelpKey(event)) {
      event.preventDefault();
      show();
    }
  };
  window.addEventListener("keydown", openOnKey);

  return {
    open: show,
    get isOpen() {
      return open;
    },
    close: () => close(true),
    destroy: () => {
      close(false);
      window.removeEventListener("keydown", openOnKey);
      dialog.remove();
    },
  };
}

function buildBody(context: Readonly<HelpContext>, t: (key: MessageKey) => string): HTMLElement[] {
  const nodes: HTMLElement[] = [element("p", "help-hint", t("help.closeHint"))];
  if (context.state === "diving") {
    nodes.push(element("p", "help-hint help-paused", t("help.paused")));
  }
  const text = (row: HelpRow, key: HelpRow["touch"]) => {
    const raw = typeof key === "string" ? t(key) : key.map(t).join(" / ");
    return row.count === undefined ? raw : raw.replace("{n}", String(row.count));
  };
  for (const section of helpSections(context)) {
    const table = element("table", "help-table", "");
    const head = table.createTHead().insertRow();
    for (const key of ["help.column.keys", "help.column.touch", "help.column.action"] as const) {
      head.append(Object.assign(element("th", "", t(key)), { scope: "col" }));
    }
    const rows = table.createTBody();
    for (const row of section.rows) {
      const line = rows.insertRow();
      line.dataset.helpRow = row.action;
      line.append(Object.assign(element("th", "", text(row, row.keys)), { scope: "row" }));
      line.insertCell().textContent = text(row, row.touch);
      line.insertCell().textContent = t(row.action);
    }
    nodes.push(element("h3", "", t(section.headingKey)), table);
  }
  // Legacy's warning from its controls paragraph, under the controls it is about.
  nodes.push(element("p", "help-safety", `${t("wreck.symbol.warning")} ${t("help.buoyancy")}`));
  return nodes;
}
