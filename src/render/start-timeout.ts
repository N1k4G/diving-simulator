/**
 * How long the renderer's chunk may take to load, and then its start, each,
 * before the dive gives up on it and shows the start error (#319;
 * `startWreckSimulation`, `PixiWreckRenderer.mount`). A safeguard: the start CI once saw hang
 * was waiting on the sound, not on Pixi (src/app/wreck-app.ts), but a chunk
 * that never arrives or a driver that never answers would hang it the same.
 *
 * A start on a desktop or a phone takes well under a second, but it is not
 * only GPU work: Pixi's `Application.init` also loads its WebGL renderer as a
 * chunk of its own, which on a slow mobile connection can take several
 * seconds. Fifteen seconds is an order of magnitude above any start seen, and
 * still short enough that a player left on an empty dive shell is told what
 * happened rather than left waiting. It is also a quarter of the 60 s the
 * end-to-end tests wait for the canvas, so a start that hangs fails there as
 * the start error, not as a timeout.
 */
export const RENDERER_START_TIMEOUT_MS = 15_000;

/** A renderer start that neither finished nor failed in time. */
export class RendererStartTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`the renderer did not start within ${timeoutMs} ms`);
    this.name = "RendererStartTimeoutError";
  }
}

/**
 * Settles as `work` does if it settles within `timeoutMs`, and otherwise
 * rejects with a RendererStartTimeoutError. Work that succeeds after the
 * timeout is handed to `onLate`, so what it built can be torn down; work that
 * fails after the timeout is dropped, since its failure was already reported.
 */
export function settleWithin<T>(
  work: Promise<T>,
  timeoutMs: number,
  onLate: (value: T) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      reject(new RendererStartTimeoutError(timeoutMs));
    }, timeoutMs);
    work.then(
      (value) => {
        if (timedOut) {
          onLate(value);
          return;
        }
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        if (timedOut) {
          return;
        }
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
