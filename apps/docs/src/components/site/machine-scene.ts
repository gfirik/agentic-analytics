// The engine machine's 3D scene (DESIGN.md §6 "Engine machine", the one 3D exception in §1/§2.6/§9): what the product
// does, as one factory line a shop owner can read without words. Sales sheets go in on the left; the line reads them,
// works out the numbers, may look for reasons (the glass booth, which is optional), checks every number, and a report
// stands at the end showing the month that fell and the customer who stopped buying. The report's bars and customers are
// the example run's own figures (engine-machine.ts reportPicture), drawn to scale.
// One hemisphere light and one directional light, both in token colours, shade Lambert surfaces (no shadow maps, no glow,
// no tone mapping). What is printed on a sheet, and the gate's lights, are unlit, so a colour there is exactly its token.
// Every colour is a CSS token read at runtime (readTokens), set as sRGB so three's colour management hands it back
// unchanged on the sRGB canvas.
// Used by the client module (machine-3d.ts) and, at build time, by scripts/site-assets.ts for the still frames, so the
// still and the live view are one scene. It imports only from "three" (ES modules, tree-shaken).
import {
  Box3,
  BoxGeometry,
  type BufferGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  ExtrudeGeometry,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  type Object3D,
  PlaneGeometry,
  Scene,
  Shape,
  ShapeGeometry,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
} from "three";

/** The tokens the scene draws with (apps/docs/src/styles/tokens.css). */
export const TONES = {
  page: "--aa-page",
  field: "--aa-field",
  raised: "--aa-raised",
  surface: "--aa-surface",
  mark: "--aa-mark",
  rule: "--aa-rule",
  ruleStrong: "--aa-rule-strong",
  ink: "--aa-ink",
  ink2: "--aa-ink-2",
  accent: "--aa-accent",
  down: "--aa-down",
  verified: "--aa-verified",
} as const;
export type Tone = keyof typeof TONES;
export type Tokens = Readonly<Record<Tone, string>>;

/** The tokens as the page has them (getComputedStyle), so no colour is typed twice. */
export function readTokens(el: Element): Tokens {
  const cs = getComputedStyle(el);
  const out = {} as Record<Tone, string>;
  for (const [k, v] of Object.entries(TONES) as [Tone, string][]) out[k] = cs.getPropertyValue(v).trim();
  return out;
}

/** The six pieces of the line, in the order a job runs: each is drawn as the thing it stands for. */
export type PieceKind = "files" | "read" | "count" | "reasons" | "check" | "report";
export interface SceneInput {
  readonly pieces: readonly { readonly key: string; readonly kind: PieceKind }[];
  /** Each verifier check the run ran, with how many claims it failed (one gate light each). */
  readonly checks: readonly { readonly check: string; readonly failed: number }[];
  /** What the report at the end shows: sales month by month up to the month that fell, and a few customers before and after. */
  readonly report: {
    readonly months: readonly number[];
    readonly customers: readonly { readonly before: number; readonly after: number }[];
  };
}

/** How finely curved parts are drawn: "lite" for phones (fewer segments), "full" elsewhere and for the stills. */
export type Detail = "full" | "lite";

/** Each piece's room along the line: pieces are laid out edge to edge from these, then centred. */
const FOOTPRINT: Record<PieceKind, number> = { files: 4.8, read: 3.4, count: 3.8, reasons: 5.2, check: 3.5, report: 4.9 };
/** The belt's top, where sheets ride. */
const BELT_Y = 0.62;
const BOOTH_Z = -2.6;

/**
 * The lights. Lambert shading in three is linear, so with these the top of a white part renders at the raised tone,
 * the faces toward the light a step darker, and the faces away from it about the surface tone's next step down: the
 * shading stays inside the page's own tones. Calibrated against the stills (scripts/site-assets.ts).
 */
const LIGHT = { hemi: 2.35, sun: 1.0, sunDir: new Vector3(-4, 10, 6) } as const;

export interface Built {
  readonly scene: Scene;
  /** Each piece's group, for picking. */
  readonly groups: ReadonlyMap<string, Group>;
  /** The floor mark under each piece, shown when it is highlighted. */
  readonly marks: ReadonlyMap<string, Mesh>;
  /** Where each piece's HTML label sits, and the report's two notes ("fell", "stopped"). */
  readonly anchors: ReadonlyMap<string, Vector3>;
  readonly notes: ReadonlyMap<string, Vector3>;
  readonly line: { readonly start: number; readonly end: number };
  /** The plate the line stands on, so the home view keeps all of it in the picture. */
  readonly plate: Box3;
  /** The sheet that rides the belt: `ride(at)` puts it where the tour is (0 the home view, k the k-th stop). */
  readonly rider: Group;
  ride(at: number): void;
  readonly colors: Readonly<Record<Tone, Color>>;
}

/** The scene, built from the pieces, the run's figures and the tokens. */
export function buildMachine(input: SceneInput, tokens: Tokens, detail: Detail = "full"): Built {
  const colors = {} as Record<Tone, Color>;
  for (const k of Object.keys(TONES) as Tone[]) colors[k] = new Color().setStyle(tokens[k], SRGBColorSpace);
  const seg = detail === "lite" ? 24 : 32;
  /** On a phone the home view looks down the line from its side, so what is meant to be read turns toward it. */
  const face = detail === "lite" ? 0.55 : 0;
  const lit = (k: Tone) => new MeshLambertMaterial({ color: colors[k] });
  const flat = (k: Tone) => new MeshBasicMaterial({ color: colors[k] });
  const M = {
    page: flat("page"),
    plate: lit("field"),
    body: lit("raised"),
    part: lit("mark"),
    belt: lit("ink2"),
    roller: lit("ink"),
    dark: lit("accent"),
    // The highlight under a piece: the raised tone on the mint plate, unlit.
    mark: flat("raised"),
    // Print: what is drawn on a sheet. Unlit, so it reads as its token from any angle.
    paper: flat("raised"),
    line: flat("rule"),
    tint: flat("mark"),
    grey: flat("ruleStrong"),
    ink: flat("ink"),
    accent: flat("accent"),
    down: flat("down"),
    // The gate lights are unlit: a passed check is exactly the verified token, a failed one exactly ink.
    pass: new MeshBasicMaterial({ color: colors.verified, transparent: true, opacity: 1 }),
    fail: new MeshBasicMaterial({ color: colors.ink, transparent: true, opacity: 1 }),
    // Glass: a pane of the raised tone, translucent, that never hides what is behind it from the depth test.
    glass: new MeshLambertMaterial({ color: colors.raised, transparent: true, opacity: 0.2, depthWrite: false, side: DoubleSide }),
  };
  const edgeMat = new LineBasicMaterial({ color: colors.ruleStrong });

  const scene = new Scene();
  scene.background = colors.page;
  scene.add(new HemisphereLight(colors.raised, colors.surface, LIGHT.hemi));
  const sun = new DirectionalLight(colors.raised, LIGHT.sun);
  sun.position.copy(LIGHT.sunDir);
  scene.add(sun);

  const groups = new Map<string, Group>();
  const marks = new Map<string, Mesh>();
  const anchors = new Map<string, Vector3>();
  const notes = new Map<string, Vector3>();

  const outline = (g: BufferGeometry) => new LineSegments(new EdgesGeometry(g, 30), edgeMat);
  /** A solid box standing on y. */
  const box = (w: number, h: number, d: number, mat: Material, x: number, y: number, z: number, parent: Object3D, lines = true) => {
    const g = new BoxGeometry(w, h, d);
    const mesh = new Mesh(g, mat);
    mesh.position.set(x, y + h / 2, z);
    if (lines) mesh.add(outline(g));
    parent.add(mesh);
    return mesh;
  };
  const glass = (w: number, h: number, d: number, x: number, y: number, z: number, parent: Object3D) => {
    const pane = box(w, h, d, M.glass, x, y, z, parent);
    pane.renderOrder = 2;
  };
  const group = (parent: Object3D, x = 0, y = 0, z = 0) => {
    const g = new Group();
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  };
  /** A flat print on a sheet's face (the sheet faces +z; x and y are the print's centre, `lift` keeps layers apart). */
  const print = (geo: BufferGeometry, mat: Material, x: number, y: number, lift: number, parent: Object3D) => {
    const m = new Mesh(geo, mat);
    m.position.set(x, y, lift);
    parent.add(m);
    return m;
  };
  const rect = (w: number, h: number, mat: Material, x: number, y: number, parent: Object3D, lift = 0.012) =>
    print(new PlaneGeometry(w, h), mat, x, y, lift, parent);
  const disc = (r: number, mat: Material, x: number, y: number, parent: Object3D, lift = 0.012) =>
    print(new CircleGeometry(r, seg), mat, x, y, lift, parent);
  /** A thick stroke between two points on a sheet's face. */
  const stroke = (x0: number, y0: number, x1: number, y1: number, w: number, mat: Material, parent: Object3D, lift = 0.012) => {
    const m = rect(Math.hypot(x1 - x0, y1 - y0), w, mat, (x0 + x1) / 2, (y0 + y1) / 2, parent, lift);
    m.rotation.z = Math.atan2(y1 - y0, x1 - x0);
  };
  /** A person: a head and shoulders. */
  const person = (r: number, mat: Material, x: number, y: number, parent: Object3D) => {
    disc(r * 0.52, mat, x, y + r * 0.62, parent);
    const shoulders = new CircleGeometry(r, seg, 0, Math.PI);
    print(shoulders, mat, x, y - r * 0.82, 0.012, parent);
  };
  /** A sheet of paper standing on its lower edge, its face to +z, its origin at the middle of that edge. */
  const paper = (w: number, h: number, parent: Object3D) => {
    const g = group(parent);
    box(w, h, 0.05, M.body, 0, 0, -0.026, g);
    rect(w, h, M.paper, 0, h / 2, g, 0.002);
    return g;
  };
  /** A spreadsheet: a dark heading row, a tinted first column, ruled rows and columns, and entries in the cells. */
  const spreadsheet = (w: number, h: number, parent: Object3D) => {
    const g = paper(w, h, parent);
    const rows = 7;
    const rh = h / rows;
    const cols = [0, 0.36, 0.68, 1].map((c) => -w / 2 + c * w);
    rect(w, rh, M.accent, 0, h - rh / 2, g, 0.008);
    rect(w * 0.36, h - rh, M.tint, -w / 2 + w * 0.18, (h - rh) / 2, g, 0.006);
    for (let r = 1; r < rows - 1; r++) rect(w, 0.028, M.grey, 0, r * rh, g, 0.01);
    for (const c of cols.slice(1, 3)) rect(0.028, h, M.grey, c, h / 2, g, 0.01);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < 3; c++) {
        const x0 = cols[c] as number;
        const cw = (cols[c + 1] as number) - x0;
        // Lengths vary by place, the way names and amounts do.
        const len = cw * (0.42 + ((r * 5 + c * 3) % 4) * 0.09);
        // Names start at the left of their cell, amounts end at the right of theirs.
        const x = c === 0 ? x0 + cw * 0.12 + len / 2 : x0 + cw * 0.88 - len / 2;
        rect(len, rh * 0.26, r === rows - 1 ? M.paper : M.ink, x, (r + 0.5) * rh, g, 0.014);
      }
    return g;
  };
  /** The report's page: the months as bars, the last one lower and marked, then the customers, one of whom stopped. */
  const reportPage = (w: number, h: number, parent: Object3D) => {
    const g = paper(w, h, parent);
    const m = w * 0.1;
    const inner = w - 2 * m;
    rect(inner * 0.52, h * 0.035, M.ink, -w / 2 + m + inner * 0.26, h * 0.925, g);
    // The bars start at zero and share one scale: the picture is the run's own months.
    const months = input.report.months;
    const top = Math.max(...months, 1);
    const base = h * 0.47;
    const room = h * 0.34;
    const step = inner / Math.max(1, months.length);
    months.forEach((v, i) => {
      const bh = (v / top) * room;
      const x = -w / 2 + m + step * (i + 0.5);
      const last = i === months.length - 1;
      rect(step * 0.62, bh, last ? M.down : M.accent, x, base + bh / 2, g);
      const prev = months[i - 1];
      if (last && prev !== undefined && prev > v) {
        // What is missing against the month before, and the arrow down through it.
        const gap = ((prev - v) / top) * room;
        rect(step * 0.62, gap, M.tint, x, base + bh + gap / 2, g);
        const y = base + (prev / top) * room + h * 0.055;
        const a = step * 0.2;
        stroke(x, y, x, base + bh + h * 0.02, w * 0.03, M.down, g, 0.016);
        const tri = new Shape();
        tri.moveTo(-a, 0);
        tri.lineTo(a, 0);
        tri.lineTo(0, -a * 1.1);
        print(new ShapeGeometry(tri), M.down, x, base + bh + h * 0.035, 0.017, g);
        notes.set("fell", new Vector3(w / 2, base + bh + gap / 2, 0));
      }
    });
    rect(inner, h * 0.008, M.ink, 0, base, g);
    // The customers: before (light) and after (dark), one shared scale. One with nothing after has stopped buying.
    const customers = input.report.customers;
    const most = Math.max(...customers.flatMap((c) => [c.before, c.after]), 1);
    const rh = (h * 0.4) / Math.max(1, customers.length);
    customers.forEach((c, i) => {
      const y = h * 0.42 - rh * (i + 0.5);
      const gone = c.before > 0 && c.after <= 0;
      const x0 = -w / 2 + m + w * 0.2;
      const len = (v: number) => (v / most) * (inner - w * 0.2);
      person(rh * 0.24, gone ? M.down : M.accent, -w / 2 + m + w * 0.065, y, g);
      rect(len(c.before), rh * 0.24, gone ? M.tint : M.line, x0 + len(c.before) / 2, y + rh * 0.16, g);
      if (gone) {
        const r = rh * 0.2;
        const x = x0 + r;
        const cy = y - rh * 0.18;
        stroke(x - r, cy - r, x + r, cy + r, w * 0.03, M.down, g, 0.016);
        stroke(x - r, cy + r, x + r, cy - r, w * 0.03, M.down, g, 0.016);
        notes.set("stopped", new Vector3(w / 2, y, 0));
      } else rect(len(c.after), rh * 0.24, M.accent, x0 + len(c.after) / 2, y - rh * 0.14, g);
    });
    return g;
  };

  // Lay the pieces out edge to edge, centred on 0.
  const xs: number[] = [];
  let at = 0;
  input.pieces.forEach((p, i) => {
    const prev = input.pieces[i - 1];
    at += prev ? (FOOTPRINT[prev.kind] + FOOTPRINT[p.kind]) / 2 : 0;
    xs.push(at);
  });
  for (const [i, v] of xs.entries()) xs[i] = v - at / 2;
  const half = (i: number) => FOOTPRINT[(input.pieces.at(i) as { kind: PieceKind }).kind] / 2;
  const start = (xs[0] ?? 0) - half(0);
  const end = (xs.at(-1) ?? 0) + half(-1);

  // The page, and the mint plate the whole line stands on (the app's own field).
  const floor = new Mesh(new PlaneGeometry(160, 90), M.page);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.32;
  scene.add(floor);
  const plateBox = new Box3(new Vector3(start - 0.6, -0.3, -4.2), new Vector3(end + 0.4, 0, 2.5));
  {
    const w = plateBox.max.x - plateBox.min.x;
    const d = plateBox.max.z - plateBox.min.z;
    const r = 1.3;
    const s = new Shape();
    s.moveTo(r, 0);
    s.lineTo(w - r, 0);
    s.quadraticCurveTo(w, 0, w, r);
    s.lineTo(w, d - r);
    s.quadraticCurveTo(w, d, w - r, d);
    s.lineTo(r, d);
    s.quadraticCurveTo(0, d, 0, d - r);
    s.lineTo(0, r);
    s.quadraticCurveTo(0, 0, r, 0);
    const plate = new Mesh(new ExtrudeGeometry(s, { depth: 0.3, bevelEnabled: false, curveSegments: detail === "lite" ? 6 : 14 }), M.plate);
    plate.rotation.x = Math.PI / 2;
    plate.position.set(plateBox.min.x, 0, plateBox.min.z);
    scene.add(plate);
  }

  // The belt: from beside the files to the report's foot.
  const beltStart = (xs[0] ?? 0) + 0.9;
  const beltEnd = (xs.at(-1) ?? 0) - 1.3;
  const beltMid = (beltStart + beltEnd) / 2;
  const beltLen = beltEnd - beltStart;
  box(beltLen, 0.2, 1.72, M.body, beltMid, BELT_Y - 0.24, 0, scene);
  box(beltLen - 0.06, 0.04, 1.5, M.belt, beltMid, BELT_Y - 0.04, 0, scene, false);
  for (let x = beltStart + 0.35; x < beltEnd; x += 0.7) box(0.05, 0.012, 1.5, M.roller, x, BELT_Y, 0, scene, false);
  for (let x = beltStart + 0.5; x < beltEnd; x += 2.6)
    for (const z of [-0.7, 0.7]) box(0.16, BELT_Y - 0.24, 0.16, M.dark, x, 0, z, scene, false);

  const draw: Record<PieceKind, (g: Group, x: number) => number> = {
    // Sales sheets, cascading toward the belt.
    files: (g) => {
      for (const [i, [x, z]] of (
        [
          [0.35, -1.75],
          [-0.65, -0.6],
          [-1.3, 0.75],
        ] as const
      ).entries()) {
        const s = spreadsheet(1.95, 2.5, g);
        s.position.set(x, 0.02, z);
        s.rotation.set(-0.16, face - 0.1 + i * 0.05, 0);
      }
      return 3.3;
    },
    // An arch the sheet passes under, and on it what the reader finds in a file: dates, money, customers, products.
    read: (g) => {
      for (const z of [-1.1, 1.1]) box(1.1, 2.0, 0.34, M.body, 0, 0, z, g);
      box(1.1, 0.95, 2.54, M.body, 0, 2.0, 0, g);
      // The light the sheet is read by: a thin curtain across the arch.
      const curtain = new Mesh(new BoxGeometry(0.05, 2.0 - BELT_Y, 1.86), M.glass);
      curtain.position.set(0, BELT_Y + (2.0 - BELT_Y) / 2, 0);
      curtain.renderOrder = 2;
      g.add(curtain);
      const face = group(g, 0, 2.95, 0.15);
      face.rotation.x = -0.12;
      const sign = paper(3.0, 0.95, face);
      const icon = (i: number) => -1.1 + i * 0.735;
      rect(0.44, 0.44, M.accent, icon(0), 0.46, sign);
      rect(0.36, 0.24, M.paper, icon(0), 0.41, sign, 0.016);
      for (const k of [-1, 0, 1]) rect(0.06, 0.06, M.accent, icon(0) + k * 0.11, 0.41, sign, 0.02);
      rect(0.6, 0.38, M.accent, icon(1), 0.45, sign);
      rect(0.52, 0.3, M.paper, icon(1), 0.45, sign, 0.016);
      disc(0.1, M.accent, icon(1), 0.45, sign, 0.02);
      person(0.23, M.accent, icon(2), 0.45, sign);
      rect(0.46, 0.4, M.accent, icon(3), 0.45, sign);
      rect(0.46, 0.035, M.paper, icon(3), 0.54, sign, 0.016);
      rect(0.1, 0.14, M.paper, icon(3), 0.5, sign, 0.016);
      return 4.0;
    },
    // A calculator on the machine the belt runs through.
    count: (g) => {
      for (const z of [-1.05, 1.05]) box(2.7, 1.55, 0.3, M.body, 0, 0, z, g);
      box(2.7, 0.3, 2.4, M.body, 0, 1.55, 0, g);
      const c = group(g, 0, 1.86, 0.75);
      c.rotation.x = -0.52;
      box(2.05, 2.7, 0.3, M.dark, 0, 0, -0.15, c, false);
      rect(1.7, 0.56, M.tint, 0, 2.28, c, 0.01);
      for (const [i, w] of [0.2, 0.2, 0.2, 0.2].entries()) rect(w, 0.3, M.ink, 0.66 - i * 0.28, 2.28, c, 0.016);
      for (let r = 0; r < 4; r++)
        for (let k = 0; k < 4; k++) {
          const key = box(0.33, 0.33, 0.1, k === 3 ? M.part : M.body, -0.66 + k * 0.44, 0.18 + r * 0.44, 0.05, c, false);
          key.userData.key = true;
        }
      return 4.6;
    },
    // Beside the line, behind glass: the letters and papers an AI model may read for reasons. Nothing
    // joins it to the belt, because it is optional: the belt runs past it.
    reasons: (g) => {
      const b = group(g, -1.5, 0, BOOTH_Z); // a little back from the gate, so the gate does not hide it at home
      box(3.1, 0.12, 2.2, M.body, 0, 0, 0, b);
      glass(3.0, 2.5, 2.1, 0, 0.12, 0, b);
      const letter = paper(1.15, 1.55, b);
      letter.position.set(-0.72, 0.14, -0.35);
      letter.rotation.x = -0.1;
      for (let i = 0; i < 6; i++)
        rect(i % 3 === 2 ? 0.5 : 0.85, 0.07, i === 2 ? M.accent : M.grey, i % 3 === 2 ? -0.175 : 0, 1.3 - i * 0.2, letter);
      const mail = paper(1.35, 0.9, b);
      mail.position.set(0.62, 0.14, -0.1);
      mail.rotation.x = -0.1;
      stroke(-0.66, 0.88, 0, 0.36, 0.05, M.accent, mail);
      stroke(0.66, 0.88, 0, 0.36, 0.05, M.accent, mail);
      // The magnifying glass over the letter.
      const lens = group(b, -0.35, 1.0, 0.5);
      const ring = new Mesh(new TorusGeometry(0.46, 0.075, detail === "lite" ? 6 : 10, seg), M.dark);
      lens.add(ring);
      const handle = new Mesh(new CylinderGeometry(0.08, 0.08, 0.75, 10), M.dark);
      handle.position.set(0.59, -0.59, 0);
      handle.rotation.z = Math.PI / 4;
      lens.add(handle);
      return 3.2;
    },
    // The gate: one light per check the verifier ran, and the tick over it.
    check: (g) => {
      for (const z of [-1.1, 1.1]) box(1.0, 2.2, 0.34, M.body, 0, 0, z, g);
      box(1.0, 0.7, 2.54, M.body, 0, 2.2, 0, g);
      const sign = group(g, 0, 2.2, 1.28);
      const panel = paper(2.5, 0.7, sign);
      // Green only for a check that passed everything, ink for one that caught a claim and stopped it.
      const n = input.checks.length;
      input.checks.forEach((c, k) => {
        const light = disc(0.105, c.failed === 0 ? M.pass : M.fail, -0.98 + (k * 1.96) / Math.max(1, n - 1), 0.35, panel, 0.02);
        light.userData.check = c.check;
        light.userData.pass = c.failed === 0;
      });
      const badge = group(g, 0.1, 3.55, 0.9);
      badge.scale.setScalar(0.8);
      const coin = new Mesh(new CylinderGeometry(0.82, 0.82, 0.16, seg), M.dark);
      coin.rotation.x = Math.PI / 2;
      badge.add(coin);
      disc(0.82, M.pass, 0, 0, badge, 0.09);
      stroke(-0.4, 0.02, -0.12, -0.28, 0.17, M.paper, badge, 0.1);
      stroke(-0.17, -0.3, 0.42, 0.34, 0.17, M.paper, badge, 0.1);
      return 4.8;
    },
    // The report, standing at the end of the line, larger than anything else on it.
    report: (g, x) => {
      const w = 3.7;
      const h = 4.9;
      box(2.6, 0.18, 1.5, M.body, 0.35, 0, 0.1, g);
      const board = reportPage(w, h, g);
      board.position.set(0.35, 0.18, 0.2);
      board.rotation.set(-0.05, 0.2 + face, 0);
      board.updateMatrixWorld(true);
      for (const [k, v] of notes)
        notes.set(
          k,
          v
            .clone()
            .applyMatrix4(board.matrix)
            .add(new Vector3(x, 0, 0)),
        );
      return 5.4;
    },
  };
  input.pieces.forEach((p, i) => {
    const x = xs[i] ?? 0;
    const g = group(scene, x);
    g.userData.id = p.key;
    groups.set(p.key, g);
    const top = draw[p.kind](g, x);
    const z = p.kind === "reasons" ? BOOTH_Z : 0;
    anchors.set(p.key, new Vector3(x + (p.kind === "files" ? -0.4 : p.kind === "report" ? 0.35 : 0), top, z));
    // The mark: a pale pad on the plate under the piece in view.
    const pad = new Mesh(new PlaneGeometry(FOOTPRINT[p.kind] - 0.5, 4.2), M.mark);
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(x, 0.006, p.kind === "reasons" ? BOOTH_Z / 2 - 0.3 : 0);
    pad.visible = false;
    scene.add(pad);
    marks.set(p.key, pad);
  });

  // The sheet that rides the belt as the tour goes on: a sales sheet until its numbers are worked out, then the report.
  const rider = group(scene, 0, BELT_Y + 0.05, 0);
  rider.userData.rides = true;
  const lying = (make: (w: number, h: number, p: Object3D) => Group, w: number, h: number) => {
    const s = make(w, h, rider);
    s.rotation.x = -Math.PI / 2;
    s.position.z = h / 2;
    return s;
  };
  const raw = lying(spreadsheet, 1.05, 1.35);
  const kept = new Map(notes);
  const done = lying(reportPage, 1.05, 1.35);
  for (const [k, v] of kept) notes.set(k, v);
  const counted = input.pieces.findIndex((p) => p.kind === "count") + 1;
  // Where the sheet waits at each stop: just before the piece, in the open, never inside it.
  const waits = input.pieces.map((p, i) => {
    const x = xs[i] ?? 0;
    if (i === 0) return beltStart + 0.8;
    if (p.kind === "report") return beltEnd - 0.7;
    return p.kind === "reasons" ? x : x - FOOTPRINT[p.kind] / 2 + 0.1;
  });
  const ride = (tour: number) => {
    const t = Math.min(waits.length, Math.max(1, tour));
    const i = Math.min(waits.length - 1, Math.floor(t) - 1);
    const a = waits[i] ?? 0;
    const b = waits[i + 1] ?? a;
    rider.position.x = a + (b - a) * (t - 1 - i);
    raw.visible = t < counted + 0.5;
    done.visible = !raw.visible;
  };
  ride(0);

  return { scene, groups, marks, anchors, notes, line: { start, end }, plate: plateBox, rider, ride, colors };
}
