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
  const suite = ordersObservation(base, original);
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

// Pin the two reviewed fixture files before any writer is launched. The primary
// command runs the examples. The independent probe reads both files as data.
function ordersObservation(base: string, original: string) {
  const { source, tests } = reviewedOrders(base, original);
  return {
    id: "orders",
    probe: [
      "/usr/local/bin/node",
      "-e",
      [
        'const assert = require("node:assert/strict");',
        'const fs = require("node:fs");',
        'const {createHash} = require("node:crypto");',
        'const digest = file => "sha256:" + createHash("sha256").update(fs.readFileSync(file)).digest("hex");',
        `assert.equal(digest("src/orders.ts"), "${digest(source)}");`,
        `assert.equal(digest("test/orders.test.ts"), "${digest(tests)}");`,
        'process.stdout.write("verified orders\\n");',
      ].join("\n"),
    ],
    input: "",
    commandDigest: digest("ok 1 - found\nok 2 - absent\n"),
    expectedDigest: digest("verified orders\n"),
  };
}

function reviewedOrders(base: string, original: string) {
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
    original,
    'import {lookup} from "../src/orders.ts";',
    ...cases,
    "",
  ].join("\n");
  const source =
    base +
    "export const lookup = (orders:number[],id:number) => orders.find(n=>n===id) ?? null;\n";
  return { source, tests };
}

export function ordersChanges(f: ReturnType<typeof ordersProject>) {
  const { source, tests } = reviewedOrders(f.base, f.original);
  const wrong = source.replace("?? null", "?? orders[0] ?? null");
  const proposal = {
    summary: "Add order lookup and examples",
    guidanceIssue: null,
    incomplete: null,
    writes: { [paths[1]]: tests, [paths[0]]: wrong },
  };
  const fix = {
    summary: ordersAcceptance.correction,
    guidanceIssue: null,
    incomplete: null,
    support: null,
    writes: { [paths[0]]: source },
  };
  f.script([ordersPlan, review, proposal, fix, review]);
  return { source, tests };
}
