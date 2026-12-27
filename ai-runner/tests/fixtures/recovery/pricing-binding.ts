import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const pricingImage = "sha256:" + "f".repeat(64);

export function installPricingFixture(root: string) {
  const docker = join(root, "inspect-image");
  writeFileSync(
    docker,
    `#!${process.execPath}
const [operation, command, flag, format, id] = process.argv.slice(6);
if (operation !== "image" || command !== "inspect" || flag !== "--format" ||
    format !== "{{json .}}" || id !== ${JSON.stringify(pricingImage)}) process.exit(1);
console.log(JSON.stringify({Id: id, Os: "linux", Config: {Volumes: null}}));
`,
    { mode: 0o700 },
  );
  const quotes = join(root, "quote-requests.jsonl");
  const runtime = join(root, "pricing-runtime.mjs");
  writeFileSync(
    runtime,
    `import { appendFileSync } from "node:fs";
import runtime from "./runtime.mjs";
export default {
  ...runtime,
  dockerExecutable: ${JSON.stringify(docker)},
  dockerSocket: ${JSON.stringify(join(root, "unused.sock"))},
  async pricing({ exit, kind, threadId, usage }, signal) {
    signal.throwIfAborted();
    appendFileSync(${JSON.stringify(quotes)},
      JSON.stringify({ exit, kind, threadId, usage }) + "\\n");
    return process.argv.includes("unpriced")
      ? null
      : { source: "provider-receipt", chargeUsd: "0.50" };
  },
};
`,
    { mode: 0o600 },
  );
  writeFileSync(
    join(root, "setup.mjs"),
    `process.env.AI_RUNNER_RUNTIME = ${JSON.stringify(runtime)};\n`,
  );
  return quotes;
}
