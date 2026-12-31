// How the engine machine is looked at (DESIGN.md §6 "Engine machine"): the home view, the view at each stop of the tour,
// and the still frames rendered from them at build time (scripts/site-assets.ts). The scene itself is machine-scene.ts.
import { Box3, OrthographicCamera, SRGBColorSpace, Vector3, WebGLRenderer } from "three";
import { type Built, buildMachine, type PieceKind, type SceneInput, type Tokens } from "./machine-scene.ts";

/**
 * Where the camera stands at each stop: the direction it looks from. Each stop has its own, so scrolling walks the reader
 * round the line: in at the files, along the belt, over the calculator, past the booth, up to the gate, then face to face
 * with the report.
 */
export const SHOTS: Readonly<Record<PieceKind, Vector3>> = {
  files: new Vector3(-0.55, 0.42, 1).normalize(),
  read: new Vector3(-1.05, 0.5, 0.9).normalize(),
  count: new Vector3(0.45, 1.05, 1).normalize(),
  reasons: new Vector3(0.2, 0.42, 1).normalize(),
  check: new Vector3(0.6, 0.3, 1).normalize(),
  report: new Vector3(-0.1, 0.12, 1).normalize(),
};

/** The directions the home view may look from (it picks the one that draws the machine largest for the canvas). */
export const HOME_DIRS = [
  [0.28, 0.5],
  [0.5, 0.55],
  [0.9, 0.7],
  [1.35, 0.85],
  [2, 1.5],
].map(([x, y]) => new Vector3(x, y, 1).normalize());

/** Room above the machine for the HTML labels, and below it, as shares of the view's height. */
export const HOME_MARGIN = { top: 0.16, bottom: 0.08 } as const;

export interface View {
  readonly dir: Vector3;
  readonly target: Vector3;
  /** The scene width the view shows at zoom 1. */
  readonly width: number;
}

/**
 * The view that fits the machine (every piece and its label anchor) into a canvas of this aspect, as large as it can
 * be drawn, from the given directions: the projected bounds, with room above for the HTML labels. With `only`, it fits
 * just those pieces (a tour stop's group, site v5).
 */
export function fitView(
  b: Built,
  aspect: number,
  dirs: readonly Vector3[] = HOME_DIRS,
  margin: { readonly top: number; readonly bottom: number } = HOME_MARGIN,
  only?: readonly string[],
): View {
  const points: Vector3[] = [];
  const box = new Box3();
  const keep = (k: string) => !only || only.includes(k);
  for (const [k, g] of b.groups) {
    if (!keep(k)) continue;
    box.setFromObject(g);
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) points.push(new Vector3(x, y, z));
  }
  for (const [k, a] of b.anchors) if (keep(k)) points.push(a.clone());
  if (!only)
    for (const x of [b.plate.min.x, b.plate.max.x]) for (const z of [b.plate.min.z, b.plate.max.z]) points.push(new Vector3(x, 0, z));
  const cam = new OrthographicCamera();
  let best: View | null = null;
  for (const dir of dirs) {
    cam.position.copy(dir).multiplyScalar(60);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    const inv = cam.matrixWorldInverse;
    let x0 = Number.POSITIVE_INFINITY;
    let x1 = Number.NEGATIVE_INFINITY;
    let y0 = Number.POSITIVE_INFINITY;
    let y1 = Number.NEGATIVE_INFINITY;
    const p = new Vector3();
    for (const q of points) {
      p.copy(q).applyMatrix4(inv);
      x0 = Math.min(x0, p.x);
      x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y);
      y1 = Math.max(y1, p.y);
    }
    const w = (x1 - x0) * 1.06;
    const h = (y1 - y0) / (1 - margin.top - margin.bottom);
    const width = Math.max(w, h * aspect);
    // Centred in the view, less the label room above and the margin below (the same whether the width or the height
    // limits the fit, so a wide machine in a tall view sits in the middle, not on the floor).
    const cy = (y0 + y1) / 2 + ((margin.top - margin.bottom) * (width / aspect)) / 2;
    // The centre, back in the world, at the origin's depth (an orthographic view: any depth on the line of sight).
    const target = new Vector3((x0 + x1) / 2, cy, -60).applyMatrix4(cam.matrixWorld);
    if (!best || width < best.width) best = { dir, target, width };
  }
  return best as View;
}

/** An orthographic camera looking from `dir` at `target`, sized so `width` scene units fill the view's width. */
export function placeCamera(camera: OrthographicCamera, dir: Vector3, target: Vector3, aspect: number, width: number) {
  const h = width / aspect;
  camera.left = -width / 2;
  camera.right = width / 2;
  camera.top = h / 2;
  camera.bottom = -h / 2;
  camera.near = 0.1;
  camera.far = 200;
  camera.position.copy(target).addScaledVector(dir, 60);
  camera.lookAt(target);
  camera.updateProjectionMatrix();
}

/** The room around a stop's piece: more above it, for its label. */
export const STOP_MARGIN = { top: 0.12, bottom: 0.08 } as const;
/** How much wider than its piece a stop's view is, so its neighbours show at the edges and the reader keeps their place. */
export const STOP_ROOM = 1.08;

/** The view at one stop of the tour: its own piece, from its own direction. */
export function stopView(b: Built, piece: { readonly key: string; readonly kind: PieceKind }, aspect: number): View {
  const v = fitView(b, aspect, [SHOTS[piece.kind]], STOP_MARGIN, [piece.key]);
  return { ...v, width: v.width * STOP_ROOM };
}

/** The stills' WebP quality: flat-shaded faces on a flat page keep their edges at this setting. */
const WEBP_QUALITY = 0.8;

/**
 * The still frames (build time, scripts/site-assets.ts): the home view for a wide stage (desktop) and a tall one
 * (phones), each as WebP and PNG data URLs, and one WebP per stop of the tour (the story told in pictures, shown where
 * nothing may move). All from the same scene, lights and views as the live section, with no labels (labels are HTML,
 * DESIGN.md §6).
 */
export function renderStills(
  input: SceneInput,
  tokens: Tokens,
  sizes: {
    readonly wide: readonly [number, number];
    readonly tall: readonly [number, number];
    readonly stop: readonly [number, number];
  },
) {
  const canvas = document.createElement("canvas");
  const renderer = new WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = SRGBColorSpace;
  const camera = new OrthographicCamera();
  const shot = (built: Built, [w, h]: readonly [number, number], v: View) => {
    renderer.setSize(w, h, false);
    placeCamera(camera, v.dir, v.target, w / h, v.width);
    renderer.render(built.scene, camera);
    return { webp: canvas.toDataURL("image/webp", WEBP_QUALITY), png: canvas.toDataURL("image/png") };
  };
  const full = buildMachine(input, tokens, "full");
  const lite = buildMachine(input, tokens, "lite");
  const home = (b: Built, size: readonly [number, number]) => shot(b, size, fitView(b, size[0] / size[1]));
  const out = {
    wide: home(full, sizes.wide),
    tall: home(lite, sizes.tall),
    stops: input.pieces.map((p, i) => {
      full.ride(i + 1);
      return shot(full, sizes.stop, stopView(full, p, sizes.stop[0] / sizes.stop[1])).webp;
    }),
  };
  renderer.dispose();
  return out;
}
