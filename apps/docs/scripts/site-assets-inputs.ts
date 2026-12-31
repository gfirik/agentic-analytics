// What public/og.png and public/favicon.ico are rendered from (scripts/site-assets.ts). The renderer records this hash
// in scripts/site-assets.json; scripts/test/site-assets.test.ts fails when an input changed without re-rendering.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const DOCS_DIR = join(import.meta.dirname, "..");
const ROOT = join(DOCS_DIR, "..", "..");

/**
 * The inputs, as paths relative to the repo root: the run data, the mark, the renderer and the font versions; for the
 * engine machine's static images also its scene, its station data and the colour tokens (three's version is in
 * package.json).
 */
export const SITE_ASSET_INPUTS = [
  "docs/assets/readme/pipeline.json",
  "apps/docs/public/favicon.svg",
  "apps/docs/scripts/site-assets.ts",
  "apps/docs/package.json",
  "apps/docs/src/components/site/machine-scene.ts",
  "apps/docs/src/components/site/machine-views.ts",
  "apps/docs/src/components/site/engine-machine.ts",
  "apps/docs/src/styles/tokens.css",
] as const;

/** The engine machine's still frames (public/), rendered by site-assets.ts from the same scene as the live view. */
export const MACHINE_STILLS = [
  "machine-wide.webp",
  "machine-wide.png",
  "machine-tall.webp",
  "machine-tall.png",
  "machine-files.webp",
  "machine-read.webp",
  "machine-count.webp",
  "machine-reasons.webp",
  "machine-check.webp",
  "machine-report.webp",
] as const;

export function siteAssetInputsHash(): string {
  const h = createHash("sha256");
  for (const rel of SITE_ASSET_INPUTS) {
    h.update(rel);
    h.update(readFileSync(join(ROOT, rel)));
  }
  return h.digest("hex");
}

export const SITE_ASSETS_MANIFEST = join(DOCS_DIR, "scripts", "site-assets.json");

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** What site-assets.ts records: the inputs' hash and the sha256 of each rendered file, so a hand-edited manifest can't pass. */
export function siteAssetsManifest() {
  return {
    inputs: siteAssetInputsHash(),
    outputs: {
      "public/og.png": sha256(join(DOCS_DIR, "public", "og.png")),
      "public/favicon.ico": sha256(join(DOCS_DIR, "public", "favicon.ico")),
      ...Object.fromEntries(MACHINE_STILLS.map((f) => [`public/${f}`, sha256(join(DOCS_DIR, "public", f))])),
    },
  };
}
