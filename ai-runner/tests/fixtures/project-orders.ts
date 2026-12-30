import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ordersAcceptance } from "./project-acceptance.js";
import { projectCli } from "./project-cli.js";
import { environment, review } from "./project-task.js";

export const ordersExample = resolve("examples/orders.json");
const { paths, subjects, plan } = ordersAcceptance;
export const ordersScope = [{ files: paths, subjects }];
export const ordersStep = { ...plan.steps[0], scope: ordersScope };
export const ordersPlan = { ...plan, steps: [ordersStep] };

export function ordersProject(cleanup: (dispose: () => void) => void) {
  const f = projectCli();
  cleanup(f.dispose);
  f.git("rm", "-q", "AGENTS.md", "src/AGENTS.md");
  mkdirSync(join(f.repo, "test"));
  const original =
    'import assert from "node:assert/strict";\nimport {list} from "../src/orders.ts";\nassert.deepEqual(list([]), []);\nassert.deepEqual(list([17]), [17]);\n';
  const base = "export const list = (orders: number[]) => [...orders];\n";
  writeFileSync(join(f.repo, paths[0]), base);
  writeFileSync(join(f.repo, paths[1]), original);
  f.git("add", ".");
  f.git("commit", "-qm", "Keep existing orders assertions");
  const suite = ordersObservation(original);
  f.configure({
    scope: ordersScope,
    checks: [["/usr/local/bin/node", paths[1]]],
    timeoutSeconds: 30,
    environment: {
      image: process.env.AI_RUNNER_CHECKS_IMAGE ?? environment.image,
      suites: [suite],
    },
  });
  f.script([ordersPlan, review]);
  return { ...f, base, original, suite };
}

const digest = (output: string) =>
  "sha256:" + createHash("sha256").update(output).digest("hex");

// The fixed probe is carried in the approved recipe, outside the editable
// test file. It independently checks lookup behavior and assertion retention.
function ordersObservation(original: string) {
  return {
    id: "orders",
    probe: [
      "/usr/local/bin/node",
      "-e",
      [
        'const assert = require("node:assert/strict");',
        'const fs = require("node:fs");',
        'const {list, lookup} = require("./src/orders.ts");',
        "assert.deepEqual(list([]), []);",
        "assert.deepEqual(list([17]), [17]);",
        "assert.equal(lookup([17, 23], 23), 23);",
        "assert.equal(lookup([17], 23), null);",
        `assert(fs.readFileSync("test/orders.test.ts", "utf8").startsWith(${JSON.stringify(original)}));`,
        'process.stdout.write("verified orders\\n");',
      ].join("\n"),
    ],
    input: "",
    commandDigest: digest("ok 1 - found\nok 2 - absent\n"),
    expectedDigest: digest("verified orders\n"),
  };
}

export function ordersChanges(f: ReturnType<typeof ordersProject>) {
  const cases = Object.entries(ordersAcceptance.scenarios).map(
    ([name, { stored, lookup, expected }], index) => {
      const assertion = `assert.equal(lookup(${JSON.stringify(stored)}, ${lookup}), ${expected});`;
      return [
        `try { ${assertion} console.log("ok ${index + 1} - ${name}"); }`,
        `catch (error) { console.log("not ok ${index + 1} - ${name}"); console.error(error.message); process.exitCode = 1; }`,
      ].join("\n");
    },
  );
  const tests = [
    f.original,
    'import {lookup} from "../src/orders.ts";',
    ...cases,
    "",
  ].join("\n");
  const source =
    f.base +
    "export const lookup = (orders:number[],id:number) => orders.find(n=>n===id) ?? null;\n";
  const wrong = source.replace("?? null", "?? orders[0] ?? null");
  const proposal = {
    summary: "Add order lookup and examples",
    checks: ["orders"],
    writes: { [paths[1]]: tests, [paths[0]]: wrong },
  };
  const fix = {
    summary: ordersAcceptance.correction,
    checks: ["orders"],
    writes: { [paths[0]]: source },
  };
  f.script([ordersPlan, review, proposal, fix, review]);
  return { source, tests };
}
