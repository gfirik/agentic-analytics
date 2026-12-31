// The viewer's files inside the standalone binary: the entry that scripts/build-binary.ts writes sets them before the
// CLI starts. Empty in a clone, where the server reads apps/viewer/dist.
let files: ReadonlyMap<string, Uint8Array> | undefined;

export const setViewerFiles = (f: ReadonlyMap<string, Uint8Array>): void => {
  files = f;
};
export const viewerFiles = (): ReadonlyMap<string, Uint8Array> | undefined => files;
