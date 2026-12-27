import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { systemGit } from "../../../src/infrastructure/config/system-git.js";
import type { inspectDemo } from "./offline-demo-evidence.js";
import {
  demoAcceptance,
  demoBranch,
  demoCliArgs,
  demoEnvironment,
  type DemoRun,
} from "./offline-demo.js";

const shell = (words: string[]) =>
  words.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ");

export function retainDemo(
  run: DemoRun,
  inspection: ReturnType<typeof inspectDemo>,
) {
  const { fixture, before, after, head } = run;
  const { root, git, mainTip } = fixture;
  const evidencePath = join(root, "evidence");
  mkdirSync(evidencePath, { mode: 0o700 });
  const write = (file: string, value: string) => {
    writeFileSync(join(root, file), value, { mode: 0o600, flag: "wx" });
  };
  const json = (file: string, value: unknown) =>
    write(file, `${JSON.stringify(value, null, 2)}\n`);
  json("status.json", inspection.status);
  json("private-report.json", inspection.report);
  for (const [file, value] of Object.entries(inspection.evidence))
    json(`evidence/${file}.json`, value);
  write("before-refund.cjs.txt", before);
  write("after-refund.cjs.txt", after);
  write(
    "changes.diff",
    `${git("diff", "--no-ext-diff", "--no-textconv", mainTip, head)}\n`,
  );
  write("README.md", handoff(run, inspection));
  return root;
}

function handoff(
  run: DemoRun,
  { status, ids }: ReturnType<typeof inspectDemo>,
) {
  const { fixture, scenario, ref, head, tree, image } = run;
  const { root, mainTip } = fixture;
  const isolated = (env: Record<string, string>) => [
    "/usr/bin/env",
    "-i",
    ...Object.entries(env).map(([key, value]) => `${key}=${value}`),
  ];
  const env = isolated(demoEnvironment(run));
  const cli = [process.execPath, ...demoCliArgs(run)];
  const acceptance = demoAcceptance(run, status.readyReceipt);
  const accept = status.readyReceipt
    ? [
        "## Owner acceptance",
        "",
        `Ready receipt \`${status.readyReceipt}\` verifies commit \`${head}\` for plan \`${ref}\`.`,
        "After reviewing the evidence, the same local operator can record acceptance of this synthetic commit in the private store. The command loads the original synthetic fixture runtime from this result directory, rechecks the approved profile, current Git state and exact receipt, and records the local acceptance. It uses the same pinned checker image and local Docker socket.",
        "",
        "```sh",
        shell([
          ...isolated(acceptance.env),
          process.execPath,
          ...acceptance.args,
        ]),
        shell([...env, ...cli, "status", "task"]),
        "```",
      ]
    : [
        "## Paused delivery",
        "",
        "The card commit and stage checks passed. The scripted stage review found that refund deductions need explicit coverage. The stage finding paused delivery, so there is no verified HEAD receipt to accept.",
      ];
  return [
    `# Offline delivery exercise — ${scenario.name}`,
    "",
    "Private synthetic example. Plan review, SDK turns, reviewer verdicts, token counts and USD amounts are scripted test data. The local Docker checks and Git operations ran on a disposable refund fixture. Results are limited to that fixture and provide no evidence for model quality, real billing or JVM delivery.",
    "",
    `- Run \`task\` · \`${status.phase}\` · plan \`${ref}\``,
    `- Main and task parent \`${mainTip}\``,
    `- Task HEAD \`${head}\` on \`${demoBranch}\``,
    `- Task tree \`${tree}\``,
    `- Local checker image \`${image}\``,
    `- Scripted usage ${scenario.roles.length} turns · USD ${scenario.charge} in fixture pricing`,
    "",
    "## Observed refund behavior",
    "",
    "The fixture input is 12500 original cents and a 2500 cent deduction. The baseline source returns the original 12500 cents. The task source and the observed independent Docker probe agree on the new 10000 cent refund.",
    ...(ids.failed
      ? [
          "The first candidate contained a misleading PASS comment and exited the submitted test successfully. Its independent probe showed 12501 cents, so the runner rejected that tree. It checked the corrected tree again before the scripted card review and commit.",
        ]
      : []),
    "",
    "## Inspect the retained result",
    "",
    "Run these commands from a new shell as the same local user. They use the pinned Node and the compiled CLI from the exercise checkout. Status, report and evidence open the private store without loading the fixture runtime. The saved files can be read directly if the runner checkout has moved.",
    "",
    "```sh",
    shell([
      "/bin/cat",
      join(root, "before-refund.cjs.txt"),
      join(root, "after-refund.cjs.txt"),
      join(root, "changes.diff"),
    ]),
    shell([
      ...env,
      systemGit(),
      "--no-pager",
      "-C",
      run.worktree,
      "log",
      "-1",
      "--format=commit %H%nparent %P%ntree %T",
    ]),
    shell([...env, ...cli, "status", "task"]),
    shell([...env, ...cli, "--json", "report", "task"]),
    ...[
      "review-task",
      ids.failed,
      ids.card,
      ids.cardReview,
      ids.integration,
      ids.stage,
      ids.stageReview,
      status.readyReceipt,
    ]
      .filter((id): id is string => !!id)
      .map((id) => shell([...env, ...cli, "--json", "evidence", "task", id])),
    "```",
    "",
    "`repo/` contains the isolated Git repository and `home/v2/` the private runner store. `status.json`, `private-report.json` and `private-export.json` are the saved CLI views. `evidence/` contains the inspected check receipts, local Docker diagnostics, synthetic reviews and verified Git record. Keep the whole directory private and in its original location to retain checkout and runtime bindings.",
    "",
    ...accept,
    "",
  ].join("\n");
}
