import type { BackHandler, BackNavigation } from "./platform-services";

/**
 * The back handlers the app has registered, asked newest first, as the
 * `BackNavigation` contract says (#137 A6, #296). A native shell's back
 * navigation is one of these: on the App plugin's `backButton` it calls
 * `back()`, and where that returns false it does what the plugin documents:
 * back through the WebView's history where there is some, otherwise it
 * leaves the app (`native-platform.ts`, #294). The browser's asks none
 * (`BROWSER_BACK_NAVIGATION`). Tests give the app one to press back with.
 */
export class BackHandlerStack implements BackNavigation {
  readonly #entries: { readonly handler: BackHandler }[] = [];

  onBack(handler: BackHandler): () => void {
    // An entry of its own, so the same function registered twice is removed
    // once per removal, and a removal made twice removes nothing more.
    const entry = { handler };
    this.#entries.push(entry);
    return () => {
      const index = this.#entries.indexOf(entry);
      if (index !== -1) {
        this.#entries.splice(index, 1);
      }
    };
  }

  /**
   * Asks the handlers, newest first, until one handles the back; false when
   * none does. A handler removed by one asked before it is not asked.
   */
  back(): boolean {
    for (const entry of [...this.#entries].reverse()) {
      if (this.#entries.includes(entry) && entry.handler()) {
        return true;
      }
    }
    return false;
  }

  /** How many handlers are registered. */
  get size(): number {
    return this.#entries.length;
  }
}
