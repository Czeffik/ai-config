import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ordersAcceptance } from "./project-acceptance.js";
import { projectCli } from "./project-cli.js";
import { review } from "./project-task.js";

export const ordersExample = resolve("examples/orders.json");
const { paths, subjects, plan } = ordersAcceptance;
export const ordersScope = [{ files: paths, subjects }];
export const ordersStep = { ...plan.steps[0], scope: ordersScope };
export const ordersPlan = { ...plan, steps: [ordersStep] };

export function ordersProject(
  cleanup: (dispose: () => void) => void,
  terminal = false,
) {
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
  f.configure({
    scope: ordersScope,
    checks: [
      [
        process.execPath,
        ...(terminal ? ["--require", join(f.home, "terminal.cjs")] : []),
        "--test-reporter=tap",
        paths[1],
      ],
    ],
  });
  f.script([ordersPlan, review]);
  return { ...f, base, original };
}

export function ordersChanges(f: ReturnType<typeof ordersProject>) {
  const cases = Object.entries(ordersAcceptance.scenarios).map(
    ([name, { stored, lookup, expected }]) =>
      'test("' +
      name +
      '",()=>assert.equal(lookup(' +
      JSON.stringify(stored) +
      "," +
      lookup +
      ")," +
      expected +
      "));",
  );
  const tests = [
    f.original,
    'import {lookup} from "../src/orders.ts";',
    'import {test} from "node:test";',
    ...cases,
    "",
  ].join("\n");
  const source =
    f.base +
    "export const lookup = (orders:number[],id:number) => orders.find(n=>n===id) ?? null;\n";
  const wrong = source.replace("?? null", "?? orders[0] ?? null");
  const proposal = {
    summary: "Add order lookup and examples",
    guidanceIssue: null,
    edits: [
      { path: paths[1], before: f.original, after: tests },
      { path: paths[0], before: f.base, after: wrong },
    ],
  };
  const fix = {
    summary: ordersAcceptance.correction,
    guidanceIssue: null,
    edits: [{ path: paths[0], before: wrong, after: source }],
  };
  f.script([ordersPlan, review, proposal, fix, review]);
  return { source, tests };
}
