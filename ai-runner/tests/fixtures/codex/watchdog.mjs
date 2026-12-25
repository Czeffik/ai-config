import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [, , , directory, operation, flag] = process.argv;
// Keep the native deadline later than the parent's watchdog in this scenario.
if (operation === "exec" && flag !== "--help") {
  const file = join(directory, "limits.json");
  const limits = JSON.parse(await readFile(file, "utf8"));
  await writeFile(
    file,
    JSON.stringify({ ...limits, deadline: limits.deadline + 60_000 }),
  );
}
await import("../../../src/infrastructure/codex/launcher.ts");
