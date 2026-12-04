// bootstrap.ts with one change: the platform's back is a BackHandlerStack the
// spec presses, as a native shell's back would (#296). The browser's own back
// navigation asks no handler, and dist/ carries no hook to press one, so the
// spec builds this page from the same sources instead (never into dist/).
import '../../src/app/diagnostic.css';
import { renderWreckApplication } from '../../src/app/wreck-app';
import { BackHandlerStack } from '../../src/platform/back-handlers';
import { createBrowserPlatformServices } from '../../src/platform/browser-platform';

const back = new BackHandlerStack();
/** Presses back: true where a handler took it, false where the platform would. */
window.pressBack = () => back.back();
/** How many back handlers are registered. */
window.backHandlerCount = () => back.size;

void renderWreckApplication(document.querySelector('#app'), {
  ...createBrowserPlatformServices(),
  backNavigation: back,
}).catch((error) => console.error(error));
