import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createOfflineCodexAdapter,
  type ThreadBinding,
} from "../../../src/infrastructure/codex/adapter.js";

const { request, parent, executable } = JSON.parse(process.argv[2]!);
const bindings: ThreadBinding[] = [];
const adapter = createOfflineCodexAdapter({
  executable,
  temporaryDirectory: parent,
  launcher: fileURLToPath(
    new URL("../../../src/infrastructure/codex/launcher.ts", import.meta.url),
  ),
  async bindThread(binding) {
    bindings.push(binding);
    return bindings.length === 1;
  },
});
const observed = await adapter.start(request);
const artifacts = observed.artifacts;
if (!artifacts) throw Error("Missing synthetic turn artifacts");
const mode = (await stat(artifacts.directory)).mode & 0o777;
const captured = JSON.parse(
  await readFile(
    join(artifacts.directory, "codex", "synthetic-process.json"),
    "utf8",
  ),
);
const released = await adapter.release(artifacts, "durably-recorded");
process.stdout.write(
  JSON.stringify({ observed, bindings, process: captured, mode, released }),
);
