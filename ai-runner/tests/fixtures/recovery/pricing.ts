import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function installOfflinePricing(
  root: string,
  {
    image,
    unpricedRun,
    chargeUsd,
  }: { image: string; unpricedRun: string; chargeUsd: string },
) {
  const docker = join(root, "inspect-image");
  writeFileSync(
    docker,
    `#!${process.execPath}
const [operation, command, flag, format, id] = process.argv.slice(6);
if (operation !== "image" || command !== "inspect" || flag !== "--format" ||
    format !== "{{json .}}" || id !== ${JSON.stringify(image)}) process.exit(1);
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
    return process.argv.includes(${JSON.stringify(unpricedRun)})
      ? null
      : { source: "provider-receipt", chargeUsd: ${JSON.stringify(chargeUsd)} };
  },
};
`,
    { mode: 0o600 },
  );
  writeFileSync(
    join(root, "setup.mjs"),
    `process.env.AI_RUNNER_RUNTIME = ${JSON.stringify(runtime)};\n`,
  );

  function readQuoteLog() {
    const raw = readFileSync(quotes, "utf8");
    return {
      raw,
      requests: raw
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    };
  }

  return { readQuoteLog, hasQuoteLog: () => existsSync(quotes) };
}
