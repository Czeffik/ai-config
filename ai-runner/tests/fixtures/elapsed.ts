import { hrtime } from "node:process";
import { resolve, sep } from "node:path";
import { aroundEach } from "vitest";

const components = resolve(import.meta.dirname, "../component") + sep;
const limitMs = 10_000;

// Include private setup, the operation, and its teardown. In particular a
// blocking child can prevent Vitest's own timeout callback from running.
aroundEach(async (run, { task }) => {
  const started = hrtime.bigint();
  await run();
  const elapsedMs = Number(hrtime.bigint() - started) / 1e6;
  if (task.file.filepath.startsWith(components)) return;
  if (elapsedMs > limitMs)
    throw Error(
      `Fast test took ${elapsedMs.toFixed(1)} ms including cleanup (limit ${limitMs} ms).`,
    );
});
