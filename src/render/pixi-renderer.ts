import {
  Application,
  CanvasSource,
  Container,
  FillGradient,
  Graphics,
  Sprite,
  Texture,
} from "pixi.js";

import type { PresentationState } from "../presentation/presentation-state";
import { LAYERS, type LayerId, type QualityTier } from "../sites/asset-manifest";
import { buildSceneLayers } from "../sites/layer-factory";
import { WRECK_SITE } from "../sites/wreck-site";
import { createCameraTransform, wreckCameraFocusX, type CameraTransform } from "./camera";
import {
  BUBBLE_LAYER,
  RETAINED_LAYER_ASSIGNMENT,
  visibleHalfExtentM,
  type RetainedElement,
} from "./layer-assignment";
import { FAST_ASCENT_FLASH_EDGE_PX, fastAscentFlashAlpha } from "./fast-ascent-flash";
import { narcosisVignetteAlpha, narcosisWobblePx } from "./narcosis-view";
import { diveUnderway, type SceneRenderer, type WreckSceneState } from "./renderer";
import { RENDERER_START_TIMEOUT_MS, settleWithin } from "./start-timeout";
import { SHARK_MOUTH_WIDTH_M, SHARK_SIZE_M, sharkBobM } from "./shark-view";
import {
  BOW_VISOR_ASSET_ID,
  BOW_VISOR_SHAPE,
  ENGINE_ASSET_ID,
  ENGINE_SHAPE,
  type FeaturePoint,
} from "./wreck-features";
import {
  BOAT_SHADOW_DEPTH_M,
  BOAT_X_M,
  LEGACY_M_PER_PX,
  boatBobM,
  boatRockRad,
  boatShadowStrength,
  boatShadowSwayM,
} from "./surface-boat";
import {
  SKY_BANDS,
  SKY_HIGH,
  SKY_TOP_M,
  SURFACE_BAND_M,
  SURFACE_HIGHLIGHT,
  SURFACE_SPAN_M,
  SURFACE_WATER,
  SURFACE_WAVES,
  skyBandColour,
  waveLineM,
  waveSlideM,
  type Rgb,
  type SurfaceWave,
} from "./surface-view";

const MAX_RESOLUTION = 2;
const BUBBLE_COUNT = 14;
const SITE_ID = "wreck";

// Extra world-space margin beyond the visible window, so content is resident
// before it scrolls in. Resyncs happen only once the camera has travelled
// RESYNC_DISTANCE_M, so the margin has to exceed that or content can enter the
// frame during the gap between syncs.
const CULL_MARGIN_M = 10;

// Issue #128: adaptive quality is not planned, so this never varies.
//
// The tier machinery underneath is real — every asset declares a
// `minimumQualityTier` and `buildSceneLayers` filters on it — but nothing ever
// chose a tier. `setQualityTier()` and `placementCount` were removed rather
// than left in place, because an API that advertises adaptive quality while
// the value is pinned is worse than no API: it reads as a working feature.
//
// Wiring it later means adding something that decides the tier (a frame
// budget, a device-capability probe, or a user setting), putting the setter on
// SceneRenderer, and replacing this constant. The filtering is already there
// and tested.
const QUALITY_TIER: QualityTier = "high";
const RESYNC_DISTANCE_M = 4;

export class PixiWreckRenderer implements SceneRenderer {
  readonly kind = "pixi" as const;

  #app: Application | null = null;
  #host: HTMLElement | null = null;
  #background = new Graphics();
  #world = new Container();
  #torch = new Graphics();
  #diver = new Container();
  #shark = new Graphics();
  /** The real time the shark on screen was first drawn at, for its phase. */
  #sharkSinceRealS: number | null = null;
  #bubbles: Graphics[] = [];
  #waves: Graphics[] = [];
  #viewport = { width: 1, height: 1 };
  #layers = new Map<LayerId, Container>();
  // Placement markers are pooled. Camera movement changes which features are
  // visible many times a dive; allocating a Graphics per feature per resync
  // would churn the heap for a scene whose contents barely change. Pooled per
  // asset id, since the engines and the visor have shapes of their own.
  #markerPool = new Map<string, Graphics[]>();
  #activeMarkers: Graphics[] = [];
  #lastSyncFocus: { x: number; y: number } | null = null;
  /**
   * Narcosis's tunnel vision (#220): legacy's radial gradient, drawn once per
   * viewport size at full strength and faded by the sprite's alpha, over the
   * world and not moved by its wobble, as legacy draws it after restoring.
   */
  #vignette = new Sprite();
  /** The dive boat at the surface (#222), built once; a frame moves it. */
  #boat = new Container();
  /** Its shadow under the surface, a canvas texture drawn once. */
  #boatShadow = new Sprite();
  /**
   * The fast-ascent flash (#222): four red strips along the edges of the
   * view, drawn once per viewport size; a frame sets their alpha.
   */
  #flash = new Graphics();
  /**
   * prefers-reduced-motion: the view does not wobble, and the fast-ascent
   * flash holds steady instead of pulsing (docs/decisions.md).
   */
  #reducedMotion: MediaQueryList | null = null;

  /** How long `mount` waits for Pixi to start (#319); tests shorten it. */
  readonly #startTimeoutMs: number;
  #mounting = false;

  constructor(options: { startTimeoutMs?: number } = {}) {
    this.#startTimeoutMs = options.startTimeoutMs ?? RENDERER_START_TIMEOUT_MS;
  }

  async mount(host: HTMLElement): Promise<void> {
    if (this.#app || this.#mounting) {
      throw new Error("renderer is already mounted");
    }

    const app = new Application();
    // A start that never settles, a renderer chunk that never arrives or a
    // driver that never answers, would leave the player on an empty dive
    // shell with no error (#319, a safeguard: the hang seen there was the
    // sound's, src/app/wreck-app.ts). After the timeout the start fails as
    // any other does, and the caller shows the start error. An init that
    // finishes later is destroyed unseen: its canvas was never put in the
    // page, and this renderer stays unmounted.
    this.#mounting = true;
    try {
      await settleWithin(
        app.init({
          antialias: true,
          autoDensity: true,
          autoStart: false,
          backgroundAlpha: 0,
          preference: "webgl",
          resolution: Math.min(window.devicePixelRatio || 1, MAX_RESOLUTION),
        }),
        this.#startTimeoutMs,
        () => app.destroy({ removeView: true }, { children: true }),
      );
    } finally {
      this.#mounting = false;
    }

    this.#app = app;
    this.#host = host;
    app.canvas.className = "wreck-canvas";
    app.canvas.setAttribute("aria-hidden", "true");
    host.dataset.renderer = this.kind;
    host.replaceChildren(app.canvas);
    this.#vignette.visible = false;
    this.#flash.visible = false;
    // Legacy draws the flash inside narcosis's wobble and under its vignette.
    app.stage.addChild(this.#background, this.#world, this.#flash, this.#vignette);
    this.#reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
    this.#buildRetainedScene();

    // Size first, then sync: the cull window is derived from the camera, so
    // syncing against the placeholder 1x1 viewport would populate the scene for
    // a window that does not exist.
    const bounds = host.getBoundingClientRect();
    this.resize(
      Math.max(1, bounds.width || 960),
      Math.max(1, bounds.height || 540),
    );
    this.#syncSceneLayers(
      createCameraTransform(this.#viewport, { x: 0, y: 0 }),
      true,
    );
  }

  resize(width: number, height: number, resolution?: number): void {
    const app = this.#requireApp();
    this.#viewport = {
      width: Math.max(1, width),
      height: Math.max(1, height),
    };
    if (resolution !== undefined) {
      app.renderer.resolution = Math.min(MAX_RESOLUTION, resolution);
    }
    app.renderer.resize(this.#viewport.width, this.#viewport.height);
    this.#drawBackground();
    this.#drawVignette();
    this.#drawFlash();
    // The cull window is a function of the viewport, so a resize or an
    // orientation change invalidates it even when the camera has not moved.
    // Without this, rotating to portrait keeps the landscape window and the
    // newly visible depth band stays empty until the diver travels 4 m.
    this.#lastSyncFocus = null;
  }

  render(
    presentation: Readonly<PresentationState>,
    scene: Readonly<WreckSceneState>,
  ): void {
    const app = this.#requireApp();
    const camera = createCameraTransform(this.#viewport, {
      x: wreckCameraFocusX(scene.routePositionM, scene.facing),
      y: scene.diverDepthM,
    });

    // Narcosis (#220): the world wobbles by an offset, free in Pixi, and the
    // overlay's alpha follows the index. Neither is drawn below its threshold.
    const index = presentation.narcosisIndex;
    const wobble = this.#reducedMotion?.matches
      ? { x: 0, y: 0 }
      : narcosisWobblePx(index, scene.elapsedRealS);
    const vignetteAlpha = narcosisVignetteAlpha(index);
    this.#vignette.visible = vignetteAlpha > 0;
    this.#vignette.alpha = vignetteAlpha;
    this.#world.position.set(
      this.#viewport.width / 2 + wobble.x,
      this.#viewport.height / 2 + wobble.y,
    );
    this.#world.pivot.set(camera.focus.x, camera.focus.y);
    this.#world.scale.set(camera.scale);
    this.#syncSceneLayers(camera, false);
    this.#placeBoat(presentation, scene);
    const flashAlpha = fastAscentFlashAlpha(
      diveUnderway(presentation),
      presentation.ascentRateMpm,
      scene.elapsedRealS,
      this.#reducedMotion?.matches ?? false,
    );
    this.#flash.visible = flashAlpha > 0;
    this.#flash.alpha = flashAlpha;
    this.#flash.position.set(wobble.x, wobble.y);
    this.#diver.position.set(scene.routePositionM, scene.diverDepthM);
    this.#diver.scale.x = scene.facing;
    this.#torch.visible = scene.torchOn;
    this.#placeShark(scene);

    for (let index = 0; index < this.#bubbles.length; index += 1) {
      const bubble = this.#bubbles[index];
      if (!bubble) {
        continue;
      }
      const cycle = (scene.elapsedRealS * (0.45 + index * 0.025) + index) % 8;
      const bubbleDepthM = scene.diverDepthM - 0.7 - cycle;
      bubble.position.set(
        scene.routePositionM - scene.facing * (0.5 + (index % 3) * 0.18),
        bubbleDepthM,
      );
      bubble.alpha = Math.max(0, 1 - cycle / 8) * 0.72;
      // A bubble breaks at the surface; none rises into the sky.
      bubble.visible = bubbleDepthM > 0;
    }

    SURFACE_WAVES.forEach((wave, index) => {
      const strip = this.#waves[index];
      if (strip) {
        strip.position.x = -waveSlideM(wave, scene.elapsedRealS);
      }
    });

    app.render();
  }

  destroy(): void {
    if (!this.#app) {
      return;
    }
    // The vignette's and the boat shadow's textures are this renderer's own,
    // drawn on canvases.
    for (const sprite of [this.#vignette, this.#boatShadow]) {
      if (sprite.texture !== Texture.EMPTY) {
        sprite.texture.destroy(true);
      }
    }
    this.#app.destroy({ removeView: true }, { children: true });
    if (this.#host) {
      delete this.#host.dataset.renderer;
    }
    this.#app = null;
    this.#host = null;
    this.#bubbles = [];
    this.#waves = [];
    this.#layers.clear();
    this.#markerPool.clear();
    this.#activeMarkers = [];
    this.#lastSyncFocus = null;
    this.#sharkSinceRealS = null;
    this.#reducedMotion = null;
  }

  /**
   * Legacy's shark (src/renderer.js drawScene, TASK-044) where the model
   * holds it, while one swims (#219): turned to its heading, and bobbing 4 px
   * on its swimming phase, which runs at 3 a real second from when it is
   * first drawn, as legacy's from its spawn. Built once; a frame only moves
   * it.
   */
  #placeShark(scene: Readonly<WreckSceneState>): void {
    const shark = scene.shark;
    this.#shark.visible = shark !== null;
    if (!shark) {
      this.#sharkSinceRealS = null;
      return;
    }
    this.#sharkSinceRealS ??= scene.elapsedRealS;
    this.#shark.position.set(
      shark.positionM,
      shark.depthM + sharkBobM(scene.elapsedRealS - this.#sharkSinceRealS),
    );
    this.#shark.scale.x = shark.direction;
  }

  /**
   * Legacy's boat where its site moors it (src/renderer.js drawScene, "Ship
   * on surface"), bobbing and rocking on the waves' real time, and its shadow
   * while the dive is under way (_drawBoatShadow), swaying and fading with the
   * diver's depth.
   */
  #placeBoat(
    presentation: Readonly<PresentationState>,
    scene: Readonly<WreckSceneState>,
  ): void {
    const t = scene.elapsedRealS;
    this.#boat.position.set(BOAT_X_M, boatBobM(t));
    this.#boat.rotation = boatRockRad(t);
    const shadow = boatShadowStrength(
      diveUnderway(presentation),
      scene.inOverhead,
      scene.diverDepthM,
    );
    this.#boatShadow.visible = shadow > 0;
    this.#boatShadow.alpha = shadow;
    this.#boatShadow.position.set(BOAT_X_M + boatShadowSwayM(t), BOAT_SHADOW_DEPTH_M);
  }

  #syncSceneLayers(camera: CameraTransform, force: boolean): void {
    const focus = camera.focus;
    if (
      !force &&
      this.#lastSyncFocus &&
      Math.abs(focus.x - this.#lastSyncFocus.x) < RESYNC_DISTANCE_M &&
      Math.abs(focus.y - this.#lastSyncFocus.y) < RESYNC_DISTANCE_M
    ) {
      return;
    }
    this.#lastSyncFocus = { x: focus.x, y: focus.y };

    // Derive the window from the camera rather than from constants. A fixed
    // half-height cannot describe the visible world: the camera fits a constant
    // 58 m of WIDTH, so visible height is viewport.height / scale and grows with
    // aspect ratio. At 390x844 that is ~125 m of depth on screen against a
    // 20 m half-height, which culled four on-screen placements — the engine row
    // at d=61 and the anchor at d=66 — while the diver was looking straight at
    // them. Desktop and landscape hid this because their windows are shorter
    // than the constant.
    const { halfWidthM, halfHeightM } = visibleHalfExtentM(camera);

    const layers = buildSceneLayers(SITE_ID, {
      qualityTier: QUALITY_TIER,
      cullMarginM: CULL_MARGIN_M,
      camera: {
        leftM: focus.x - halfWidthM,
        rightM: focus.x + halfWidthM,
        topM: focus.y - halfHeightM,
        bottomM: focus.y + halfHeightM,
      },
    });

    for (const marker of this.#activeMarkers) {
      marker.visible = false;
      this.#markerPool.get(marker.label)?.push(marker);
    }
    this.#activeMarkers = [];

    for (const layer of layers) {
      const container = this.#layers.get(layer.id);
      if (!container) {
        continue;
      }
      for (const placement of layer.placements) {
        const marker = this.#takeMarker(placement.assetId);
        marker.visible = true;
        marker.position.set(placement.x, placement.d);
        // Unconditional, not `if (marker.parent !== container)`. buildSceneLayers
        // sorts placements within a layer (shallowest first, then x) so the same
        // data always yields the same scene — but a pooled marker reused in the
        // container it already sits in keeps its stale child index, so that sort
        // stopped being reflected in the display list after the first resync.
        // Pixi's addChild splices an existing child out and pushes it to the
        // end, so calling it every time is what applies the ordering, which
        // shows wherever shaped placements (the engines, the visor) overlap.
        container.addChild(marker);
        this.#activeMarkers.push(marker);
      }
    }
  }

  #takeMarker(assetId: string): Graphics {
    let pool = this.#markerPool.get(assetId);
    if (!pool) {
      pool = [];
      this.#markerPool.set(assetId, pool);
    }
    const pooled = pool.pop();
    if (pooled) {
      return pooled;
    }
    // The wreck's engines and its bow visor in legacy's shapes, flat (#240
    // PR 4); a marker of one asset is only ever reused for that asset.
    const marker =
      assetId === ENGINE_ASSET_ID ? buildEngine()
      : assetId === BOW_VISOR_ASSET_ID ? buildBowVisor()
      // Provisional marker geometry. Production atlases are BLOCKED_EXTERNAL,
      // so placements are drawn as a deliberately plain shape rather than as
      // art guessed at here; the manifest already fixes the atlas/frame
      // contract they will be loaded through.
      : new Graphics()
          .circle(0, 0, 0.32)
          .fill({ color: 0x4f7f7a, alpha: 0.34 })
          .stroke({ color: 0x8fd4c8, width: 0.06, alpha: 0.5 });
    marker.label = assetId;
    return marker;
  }

  #buildRetainedScene(): void {
    // The wreck's outline behind its structures (#240): the hull from the bow
    // stem to the stern transom, the superstructure, the bridge and the
    // funnel (src/sites.js), dark, so its inside reads as inside.
    const distantHull = new Graphics()
      .poly([14, 66, 14, 28, 40, 28, 40, 22, 70, 22, 70, 18, 84, 18, 84, 14, 96, 14, 96, 18, 110, 18, 110, 22, 140, 22, 140, 28, 170, 28, 170, 66])
      .fill({ color: 0x07151b, alpha: 0.88 });

    // The seabed at the site's floor, legacy's 66 m (src/sites.js).
    const seabed = new Graphics()
      .rect(-60, 66, 280, 64)
      .fill({ color: 0x132a2b })
      .moveTo(-60, 66)
      .lineTo(220, 66)
      .stroke({ color: 0x315b52, width: 0.2, alpha: 0.8 });

    // Every structure the diver collides with, and nothing else (#240):
    // legacy's 50 boxes, flat, in the placeholder hull colours.
    const hull = new Graphics();
    for (const w of WRECK_SITE.structures) {
      const steel = w.kind === "funnel" || w.kind === "mast";
      hull
        .rect(w.x1, w.dTop, w.x2 - w.x1, w.dBottom - w.dTop)
        .fill({ color: steel ? 0x55636f : 0x33484a })
        .stroke({ color: 0x76918c, width: 0.12 });
    }

    // The guideline the diver can follow: down through the bow visor's
    // opening and aft along the vehicle deck to the main hatch.
    const route = new Graphics()
      .moveTo(9, 21)
      .bezierCurveTo(15, 21, 19, 21.5, 19, 25)
      .lineTo(19, 33)
      .bezierCurveTo(19, 34, 21, 34.5, 26, 34.5)
      .lineTo(85, 34.5)
      .stroke({ color: 0xe5d071, width: 0.16, alpha: 0.72 });

    const silt = new Graphics();
    for (let index = 0; index < 48; index += 1) {
      // On the vehicle deck's floor, legacy's 39 m.
      const x = 18 + ((index * 23) % 148);
      const y = 37.7 + ((index * 17) % 25) / 20;
      const radius = 0.05 + (index % 4) * 0.025;
      silt.circle(x, y, radius).fill({
        color: 0xb9aa83,
        alpha: 0.16 + (index % 3) * 0.05,
      });
    }

    this.#torch = new Graphics()
      .poly([0.4, -0.22, 22, -5.8, 22, 5.8, 0.4, 0.22])
      .fill({ color: 0xa9eaff, alpha: 0.11 });

    const diverBody = new Graphics()
      .ellipse(0, 0, 1.05, 0.38)
      .fill({ color: 0x111c22 })
      .stroke({ color: 0x8ccddd, width: 0.12 })
      .circle(0.92, -0.08, 0.28)
      .fill({ color: 0xe7c49b })
      .rect(-0.75, -0.53, 0.9, 0.3)
      .fill({ color: 0xd8b34d })
      .moveTo(-0.78, 0.12)
      .lineTo(-1.65, 0.62)
      .lineTo(-2.15, 0.58)
      .stroke({ color: 0x17252a, width: 0.25 });

    this.#diver.addChild(this.#torch, diverBody);

    this.#shark = buildShark();
    this.#shark.visible = false;

    // Explicit, named layers replace a flat addChild list. Draw order is now a
    // declared property of the scene rather than an accident of call order, and
    // data-driven placements have somewhere to go.
    for (const id of LAYERS) {
      const container = new Container();
      container.label = id;
      this.#layers.set(id, container);
    }

    // Draw order is only "declared" if something can read the declaration.
    // Expressed as addChild calls it was still an accident of call order, and
    // nothing could assert it — which is how silt ended up in `terrain`, below
    // the hull, hiding 31 of its 48 particles. RETAINED_LAYER_ASSIGNMENT is the
    // declaration; see render/layer-assignment.ts for why each element sits
    // where it does, and site-layers.test.ts for the invariants it must hold.
    const sky = buildSky();
    const surface = new Container();
    this.#waves = SURFACE_WAVES.map((wave) => buildWaveStrip(wave));
    surface.addChild(...this.#waves);
    this.#boat = buildBoat();
    this.#boatShadow = buildBoatShadow();
    this.#boatShadow.visible = false;

    const retained: Readonly<Record<RetainedElement, Graphics | Container>> = {
      sky,
      surface,
      boat: this.#boat,
      boatShadow: this.#boatShadow,
      distantHull,
      seabed,
      hull,
      route,
      silt,
      diver: this.#diver,
      shark: this.#shark,
    };
    for (const [element, layerId] of Object.entries(RETAINED_LAYER_ASSIGNMENT)) {
      this.#layers.get(layerId)?.addChild(retained[element as RetainedElement]);
    }

    for (const id of LAYERS) {
      const container = this.#layers.get(id);
      if (container) {
        this.#world.addChild(container);
      }
    }

    for (let index = 0; index < BUBBLE_COUNT; index += 1) {
      const bubble = new Graphics()
        .circle(0, 0, 0.08 + (index % 4) * 0.025)
        .stroke({ color: 0xbdefff, width: 0.045, alpha: 0.88 });
      this.#bubbles.push(bubble);
      this.#layers.get(BUBBLE_LAYER)?.addChild(bubble);
    }
  }

  #drawBackground(): void {
    this.#background
      .clear()
      .rect(0, 0, this.#viewport.width, this.#viewport.height)
      .fill({ color: 0x061a24 })
      .rect(0, 0, this.#viewport.width, this.#viewport.height * 0.58)
      .fill({ color: 0x0b3541, alpha: 0.72 });
  }

  /**
   * Legacy's vignette gradient (src/renderer.js drawScene, WP-020) for this
   * viewport: clear at 0.3 of the shorter side from the centre, black at 0.7
   * of the longer. Drawn here at full strength, once per size and never per
   * frame; render() sets the alpha legacy puts in the outer colour stop.
   */
  #drawVignette(): void {
    const { width, height } = this.#viewport;
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(width);
    canvas.height = Math.ceil(height);
    const context = canvas.getContext("2d");
    if (context) {
      const gradient = context.createRadialGradient(
        width / 2, height / 2, Math.min(width, height) * 0.3,
        width / 2, height / 2, Math.max(width, height) * 0.7,
      );
      gradient.addColorStop(0, "rgba(0,0,0,0)");
      gradient.addColorStop(1, "rgba(0,0,0,1)");
      context.fillStyle = gradient;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    const previous = this.#vignette.texture;
    this.#vignette.texture = new Texture({ source: new CanvasSource({ resource: canvas }) });
    if (previous !== Texture.EMPTY) {
      previous.destroy(true);
    }
  }

  /**
   * Legacy's fast-ascent strips for this viewport: red, 20 px deep along the
   * top, the bottom, the left and the right, each filled on its own so the
   * corners take two, as legacy's four fillRects do. render() sets the alpha.
   */
  #drawFlash(): void {
    const { width, height } = this.#viewport;
    const edge = FAST_ASCENT_FLASH_EDGE_PX;
    const red = { color: 0xff0000 };
    this.#flash
      .clear()
      .rect(0, 0, width, edge)
      .fill(red)
      .rect(0, height - edge, width, edge)
      .fill(red)
      .rect(0, 0, edge, height)
      .fill(red)
      .rect(width - edge, 0, edge, height)
      .fill(red);
  }

  #requireApp(): Application {
    if (!this.#app) {
      throw new Error("renderer must be mounted before use");
    }
    return this.#app;
  }
}

/**
 * Legacy's shark, heading right (src/renderer.js drawScene, TASK-044): the
 * body, the dorsal, tail and pectoral fins in rgba(40,50,60,0.85), each
 * filled on its own as legacy fills them, the mouth stroked 1.5 px in
 * rgba(20,25,30,0.9), and the eye, #111 with a rgba(200,0,0,0.5) pupil.
 */
function buildShark(): Graphics {
  const s = SHARK_SIZE_M;
  const skin = { color: 0x28323c, alpha: 0.85 };
  return new Graphics()
    .ellipse(0, 0, s, s * 0.35)
    .fill(skin)
    .poly([-s * 0.1, -s * 0.35, s * 0.05, -s * 0.85, s * 0.3, -s * 0.3])
    .fill(skin)
    .poly([-s, 0, -s * 1.5, -s * 0.5, -s * 1.2, 0, -s * 1.5, s * 0.4])
    .fill(skin)
    .poly([s * 0.1, s * 0.2, -s * 0.2, s * 0.55, -s * 0.3, s * 0.15])
    .fill(skin)
    .moveTo(s * 0.7, s * 0.08)
    .lineTo(s * 0.95, s * 0.02)
    .lineTo(s * 0.7, -s * 0.05)
    .stroke({ color: 0x14191e, alpha: 0.9, width: SHARK_MOUTH_WIDTH_M })
    .circle(s * 0.6, -s * 0.1, s * 0.06)
    .fill({ color: 0x111111 })
    .circle(s * 0.6, -s * 0.1, s * 0.03)
    .fill({ color: 0xc80000, alpha: 0.5 });
}

/** The placeholder steel of the funnel and the mast, outlined as the structures are. */
const FEATURE_STEEL = { color: 0x55636f };
const FEATURE_OUTLINE = { color: 0x76918c, width: 0.06 };
const FEATURE_DARK = { color: 0x1a1a1a };

/**
 * One of the wreck's engines on its deck (#240 PR 4, legacy's drawEngine),
 * flat: the base block, the cylinder heads and their risers, the side pipes.
 */
function buildEngine(): Graphics {
  const { block, heads, risers, pipes, pipeWidth } = ENGINE_SHAPE;
  const engine = new Graphics();
  for (const part of [...heads, ...risers]) {
    engine.rect(part.x, part.y, part.width, part.height).fill(FEATURE_DARK);
  }
  engine
    .rect(block.x, block.y, block.width, block.height)
    .fill(FEATURE_STEEL)
    .stroke(FEATURE_OUTLINE);
  for (const pipe of pipes) {
    tracePolyline(engine, pipe).stroke({ color: FEATURE_OUTLINE.color, width: pipeWidth });
  }
  return engine;
}

function tracePolyline(graphics: Graphics, points: readonly FeaturePoint[]): Graphics {
  points.forEach(([x, y], index) => (index === 0 ? graphics.moveTo(x, y) : graphics.lineTo(x, y)));
  return graphics;
}

/**
 * The bow visor hinged up over the bow opening (#240 PR 4, legacy's
 * drawBowVisor), flat: the door slab, its seam and its hinge, turned.
 */
function buildBowVisor(): Graphics {
  const { rotationRad, slab, seam, seamWidth, hinge } = BOW_VISOR_SHAPE;
  const visor = new Graphics()
    .rect(slab.x, slab.y, slab.width, slab.height)
    .fill(FEATURE_STEEL)
    .stroke(FEATURE_OUTLINE);
  tracePolyline(visor, seam)
    .stroke({ color: 0x000000, alpha: 0.45, width: seamWidth })
    .circle(hinge.x, hinge.y, hinge.radius)
    .fill(FEATURE_DARK);
  visor.rotation = rotationRad;
  return visor;
}

/**
 * Legacy's dive boat (src/renderer.js drawScene, "Ship on surface"), drawn
 * in its pixels and scaled to metres, at the waterline: its reflection,
 * flipped 6 px above the waterline at 0.16 alpha, the three wake ripples,
 * and the boat itself.
 */
function buildBoat(): Container {
  const reflection = paintShip(new Graphics(), true);
  reflection.alpha = 0.16;
  reflection.scale.y = -1;
  reflection.position.y = -6;
  const wake = new Graphics();
  for (let ring = 0; ring < 3; ring += 1) {
    wake
      .ellipse(0, 2, 70 + ring * 26, 5 + ring * 2)
      .stroke({ color: 0xe1f8ff, alpha: 0.22 * (0.5 - ring * 0.14), width: 1.4 });
  }
  const boat = new Container();
  boat.addChild(reflection, wake, paintShip(new Graphics(), false));
  boat.scale.set(LEGACY_M_PER_PX);
  return boat;
}

/**
 * Legacy's paintShip: the hull, shaded but for the reflection, its cyan
 * waterline stripe, the wheelhouse and its windows, the hardtop, the A-frame
 * at the stern, the dive ladder, the mast with the Alpha flag (white hoist,
 * blue swallowtail fly) and the diver-down flag under it. The reflection
 * leaves out the highlights and the ladder, as legacy's does. Legacy clips
 * the flags' fills to their outlines; here they are the clipped shapes.
 */
function paintShip(ship: Graphics, reflection: boolean): Graphics {
  const highlight = { color: 0xcee7f0, alpha: 0.5 };
  ship
    .moveTo(-64, 0)
    .lineTo(64, 0)
    .quadraticCurveTo(78, -2, 70, -14)
    .lineTo(-50, -16)
    .quadraticCurveTo(-66, -15, -64, -2)
    .closePath()
    .fill(
      reflection
        ? { color: 0x16252f }
        : new FillGradient({
            type: "linear",
            start: { x: 0, y: -16 },
            end: { x: 0, y: 0 },
            textureSpace: "global",
            colorStops: [
              { offset: 0, color: 0x1e3340 },
              { offset: 0.5, color: 0x16252f },
              { offset: 1, color: 0x0f1b23 },
            ],
          }),
    )
    .rect(-60, -5, 128, 2.4)
    .fill({ color: 0x34e6ff, alpha: 0.5 });
  if (!reflection) {
    ship.moveTo(-50, -16).lineTo(70, -14).stroke({ ...highlight, width: 1.4 });
  }
  ship
    .roundRect(-20, -40, 40, 26, 4)
    .fill({ color: 0x0f1b23 })
    .roundRect(-14, -36, 16, 12, 2)
    .fill(reflection ? { color: 0x96c8dc, alpha: 0.25 } : { color: 0xb4e1f0, alpha: 0.6 })
    .roundRect(8, -34, 7, 7, 2)
    .fill(reflection ? { color: 0x96c8dc, alpha: 0.18 } : { color: 0xb4e1f0, alpha: 0.45 })
    .roundRect(-26, -50, 52, 8, 3)
    .fill({ color: 0x16252f })
    .rect(-22, -42, 3, 12)
    .rect(19, -42, 3, 12)
    .fill({ color: 0x0f1b23 });
  if (!reflection) {
    ship.moveTo(-26, -50).lineTo(26, -50).stroke({ ...highlight, width: 1.2 });
  }
  ship
    .moveTo(-46, -16)
    .lineTo(-40, -44)
    .lineTo(-34, -16)
    .stroke({ color: 0x0f1b23, width: 3 });
  if (!reflection) {
    const ladder = { color: 0xb4d2dc, alpha: 0.65, width: 1.5 };
    ship.moveTo(-57, -3).lineTo(-57, 15).stroke(ladder);
    ship.moveTo(-51, -3).lineTo(-51, 15).stroke(ladder);
    for (let rung = 1; rung <= 14; rung += 4.5) {
      ship.moveTo(-57, rung).lineTo(-51, rung).stroke(ladder);
    }
  }
  ship
    .moveTo(58, -14)
    .lineTo(58, -56)
    .stroke({ color: 0xcdd5da, width: 1.6 })
    .poly([58, -56, 70, -56, 70, -39, 58, -39])
    .fill({ color: 0xf4f7f8 })
    .poly([70, -56, 84, -56, 76, -47.5, 84, -39, 70, -39])
    .fill({ color: 0x1555c0 });
  if (!reflection) {
    ship
      .poly([58, -56, 84, -56, 76, -47.5, 84, -39, 58, -39])
      .stroke({ color: 0x648cc8, alpha: 0.3, width: 0.8 });
  }
  // The diver-down flag, its white diagonal 3 px wide clipped to the flag.
  return ship
    .rect(58, -36, 20, 13)
    .fill({ color: 0xd83a39 })
    .poly([58, -24.79, 58, -23, 60.75, -23, 78, -34.21, 78, -36, 75.25, -36])
    .fill({ color: 0xf4f7f8 });
}

/**
 * Legacy's boat shadow (_drawBoatShadow) at full strength: an ellipse 80 by
 * 14 px filled with a radial gradient from 6 to 90 px, rgba(4,10,16) at 0.22,
 * a third of that halfway, clear at the edge. Drawn once on a canvas; the
 * sprite's alpha is the strength, which legacy multiplies into every stop.
 */
function buildBoatShadow(): Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 28;
  const context = canvas.getContext("2d");
  if (context) {
    const gradient = context.createRadialGradient(80, 14, 6, 80, 14, 90);
    gradient.addColorStop(0, "rgba(4,10,16,0.22)");
    gradient.addColorStop(0.5, `rgba(4,10,16,${0.22 * 0.35})`);
    gradient.addColorStop(1, "rgba(4,10,16,0)");
    context.fillStyle = gradient;
    context.beginPath();
    context.ellipse(80, 14, 80, 14, 0, 0, Math.PI * 2);
    context.fill();
  }
  const shadow = new Sprite(new Texture({ source: new CanvasSource({ resource: canvas }) }));
  shadow.anchor.set(0.5);
  shadow.scale.set(LEGACY_M_PER_PX);
  return shadow;
}

/**
 * Legacy's sky gradient, #c4e6f0 high up to #83bcd2 at the horizon
 * (src/renderer.js drawScene), in one-metre bands over the six metres the
 * camera shows above the surface.
 */
function buildSky(): Graphics {
  const width = SURFACE_SPAN_M.right - SURFACE_SPAN_M.left;
  const sky = new Graphics()
    .rect(SURFACE_SPAN_M.left, SKY_TOP_M, width, -SKY_TOP_M - SKY_BANDS)
    .fill({ color: rgb(SKY_HIGH) });
  for (let band = 0; band < SKY_BANDS; band += 1) {
    sky
      .rect(SURFACE_SPAN_M.left, -SKY_BANDS + band, width, 1)
      .fill({ color: rgb(skyBandColour(band)) });
  }
  return sky;
}

function rgb(color: Rgb): number {
  return (Math.round(color.r) << 16) | (Math.round(color.g) << 8) | Math.round(color.b);
}

/**
 * One of the surface's two sines: a band of light water from the wave line
 * down a metre, one wavelength wider than the span so that sliding it by up
 * to a wavelength never shows an edge. The first carries legacy's bright
 * line just under the surface (_drawSurfaceUnderside).
 */
function buildWaveStrip(wave: SurfaceWave): Graphics {
  const left = SURFACE_SPAN_M.left;
  const right = SURFACE_SPAN_M.right + wave.wavelengthM;
  const line = waveLineM(wave);
  const strip = new Graphics()
    .poly([...line, right, SURFACE_BAND_M, left, SURFACE_BAND_M])
    .fill({ color: SURFACE_WATER, alpha: wave.alpha });
  if (wave.highlight) {
    const { color, offsetM, widthM, alpha } = SURFACE_HIGHLIGHT;
    strip.moveTo(line[0] as number, (line[1] as number) + offsetM);
    for (let index = 2; index < line.length; index += 2) {
      strip.lineTo(line[index] as number, (line[index + 1] as number) + offsetM);
    }
    strip.stroke({ color, width: widthM, alpha });
  }
  return strip;
}
