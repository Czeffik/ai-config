import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  appendFile,
  readFile,
  rename,
  watch,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

export async function run(root) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const input = Buffer.concat(chunks);
  const { task: message } = JSON.parse(input);
  const log = join(root, "turns.json");
  const control = JSON.parse(
    await readFile(join(root, "recovery-control.json"), "utf8"),
  );
  const conflict = message.includes("## Conflict input");
  const task = JSON.parse(
    conflict ? message.split("\n\n## Conflict input\n\n").at(-1) : message,
  );
  const branch = task.target?.branch;
  const role = conflict ? "conflict-resolution" : task.assignment.role;
  const card = task.card?.id ?? null;
  const waitForTimeout =
    role === "implementer" &&
    Boolean(control.timeoutBranch) &&
    branch === control.timeoutBranch;

  if (control.moveMainDuringReview && task.purpose === "pre-sync") {
    const released = join(root, "review-release");
    const changes = watch(root, { signal: AbortSignal.timeout(30_000) });
    let event = changes.next();
    try {
      const notice = join(root, "review-starting.json");
      await writeFile(notice, JSON.stringify(task.parents), { mode: 0o600 });
      await rename(notice, join(root, "review-started.json"));
      for (;;) {
        await event;
        if (existsSync(released)) break;
        event = changes.next();
      }
    } finally {
      await changes.return();
    }
  }

  const turn = async (result) => {
    await appendFile(log, JSON.stringify({ role, card, task }) + "\n");
    for (const event of [
      {
        type: "thread.started",
        thread_id: "fixture-" + task.assignment.sessionId,
      },
      ...(control.repeatThreadId
        ? [{ type: "thread.started", thread_id: control.repeatThreadId }]
        : []),
      { type: "turn.started" },
    ])
      console.log(JSON.stringify(event));
    if (waitForTimeout) {
      await setTimeout(30_000);
      return;
    }
    for (const event of result
      ? [
          {
            type: "item.completed",
            item: {
              type: "agent_message",
              id: "fixture-result",
              phase: "final_answer",
              text: JSON.stringify({ result }),
            },
          },
          {
            type: "turn.completed",
            usage: { input_tokens: 18, output_tokens: 8 },
          },
        ]
      : [
          {
            type: "turn.failed",
            error: { message: "Synthetic provider failure" },
          },
        ])
      console.log(JSON.stringify(event));
  };

  if (
    waitForTimeout ||
    (role === "implementer" &&
      control.failBranch &&
      branch === control.failBranch)
  ) {
    await turn(null);
    return;
  }
  if (
    role === "implementer" &&
    control.clamp &&
    branch === "codex/refund-floor"
  ) {
    const cwd = process.argv[process.argv.indexOf("--cd") + 1];
    await writeFile(
      join(cwd, "refund.cjs"),
      "module.exports = ({originalCents}) => Math.max(0, originalCents);\n",
    );
    await turn({ kind: "completed" });
    return;
  }
  if (
    role === "implementer" &&
    control.twoQuestions &&
    branch === "codex/cli-fixture" &&
    card === "B" &&
    !task.decisions.length
  ) {
    await turn({
      kind: "blocker",
      question: {
        id: "receipt-wording",
        generation: 1,
        text: "Which wording should the receipt show?",
        consequence: "The receipt description changes.",
        recommendation: "Use the approved deduction wording.",
        affectedIds: ["B"],
      },
    });
    return;
  }

  const original = spawnSync(
    process.execPath,
    [join(root, "refund-codex"), ...process.argv.slice(2)],
    {
      input,
      env: process.env,
      stdio: ["pipe", "inherit", "inherit"],
    },
  );
  if (role === "implementer" && card === "C" && original.status === 0) {
    const cwd = process.argv[process.argv.indexOf("--cd") + 1];
    const path = join(cwd, "refund.cjs");
    const content = await readFile(path, "utf8");
    await appendFile(
      join(root, "sdk-writes.jsonl"),
      JSON.stringify({ path, content }) + "\n",
    );
  }
  process.exitCode = original.status ?? 1;
}
