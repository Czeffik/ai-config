import { mkdtempDisposableSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A caller cannot register cleanup until its synchronous setup returns.
export function createWorkspace<T extends object>(
  prefix: string,
  initialize: (root: string) => T,
) {
  const directory = mkdtempDisposableSync(join(realpathSync(tmpdir()), prefix));
  try {
    return {
      ...initialize(directory.path),
      root: directory.path,
      dispose: () => directory.remove(),
    };
  } catch (error) {
    directory.remove();
    throw error;
  }
}
