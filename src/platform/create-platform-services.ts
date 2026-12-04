import { Capacitor } from "@capacitor/core";

import { createBrowserPlatformServices } from "./browser-platform";
import type { PlatformServices } from "./platform-services";

/** How the platform is told and its native services loaded, for tests to stand in for. */
export interface PlatformSelection {
  readonly isNativePlatform?: () => boolean;
  readonly loadNative?: () => Promise<PlatformServices>;
}

/**
 * The platform's services, the one choice `bootstrap.ts` makes between the
 * browser and a native shell (#137 A0, #294): the native ones under Capacitor
 * (`Capacitor.isNativePlatform()`), the browser's everywhere else. The native
 * module is imported only on that branch, so the web bundle carries Capacitor's
 * core for the check and the App plugin in a chunk a browser never loads.
 */
export async function createPlatformServices(
  selection: PlatformSelection = {},
): Promise<PlatformServices> {
  const isNativePlatform =
    selection.isNativePlatform ?? (() => Capacitor.isNativePlatform());
  if (!isNativePlatform()) {
    return createBrowserPlatformServices();
  }
  const loadNative =
    selection.loadNative ??
    (async () => (await import("./native-platform")).createNativePlatformServices());
  return loadNative();
}
