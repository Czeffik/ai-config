import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const argv = process.argv.slice(2);
if (argv.includes("--help")) {
  console.log("  --effort <LEVEL>");
  process.exit(0);
}

const input = [];
for await (const chunk of process.stdin) input.push(chunk);
const prompt = Buffer.concat(input).toString("utf8");
const { task: scenario } = JSON.parse(prompt);
const conflictingThread = scenario.startsWith("conflicting-");
const task = conflictingThread
  ? scenario.slice("conflicting-".length)
  : scenario;
const cwd = argv[argv.indexOf("--cd") + 1];
const schema = argv[argv.indexOf("--output-schema") + 1];
await writeFile(
  join(process.env.CODEX_HOME, "synthetic-process.json"),
  JSON.stringify({
    argv,
    env: process.env,
    prompt,
    schema: JSON.parse(await readFile(schema, "utf8")),
  }),
);
const event = (type, rest = {}) =>
  console.log(JSON.stringify({ type, ...rest }));
const message = (value, phase = "final_answer") =>
  event("item.completed", {
    item: {
      id: phase,
      type: "agent_message",
      phase,
      text: JSON.stringify({ result: value }),
    },
  });

const corrective =
  task.startsWith("correction-") || task.startsWith("recheck-");
if (task !== "missing-thread")
  event("thread.started", {
    thread_id: corrective ? `fixture-thread-${task}` : "fixture-thread",
  });
if (
  [
    "bare-cr",
    "buffered-limit",
    "split-limit",
    "partial-timeout",
    "partial-eof",
  ].includes(task)
) {
  const secondThread =
    JSON.stringify({ type: "thread.started", thread_id: "different-thread" }) +
    "\n";
  if (task === "bare-cr") {
    process.stdout.write('{"type":\r"turn.started"}\n' + secondThread);
  } else if (task === "buffered-limit" || task === "split-limit") {
    event("turn.started");
    if (task === "split-limit") process.stdout.write(secondThread);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const largeRecord = JSON.stringify({
      type: "item.completed",
      item: { id: "large", type: "agent_message", text: "x".repeat(9000) },
    });
    process.stdout.write(
      (task === "buffered-limit" ? secondThread : "") + largeRecord + "\n",
    );
  } else {
    event("turn.started");
    process.stdout.write('{"type":"thread.started","thread_id":"different-');
    if (task === "partial-timeout")
      await new Promise((resolve) => setTimeout(resolve, 30_000));
  }
  await new Promise((resolve) => process.stdout.write("", resolve));
  process.exit(0);
}
if (task === "duplicate-thread")
  event("thread.started", { thread_id: "fixture-thread" });
if (task === "changed-thread" || conflictingThread)
  event("thread.started", { thread_id: "different-thread" });
if (conflictingThread && task === "oversized")
  event("thread.started", { thread_id: "fixture-thread" });
if (task === "startup-diagnostic")
  event("item.completed", {
    item: {
      id: "startup",
      type: "error",
      message: "synthetic private raw error",
    },
  });
event("turn.started");
message(
  task === "literal-replacement-completed"
    ? { kind: "completed", note: "synthetic \uFFFD" }
    : { kind: "completed" },
  task === "commentary-phase" ? "commentary" : "partial_answer",
);

if (
  [
    "literal-replacement-failed",
    "escaped-replacement-failed",
    "split-replacement-failed",
    "split-invalid-utf8",
    "partial-utf8-eof",
    "failed-no-lf",
  ].includes(task)
) {
  const beginning = '{"type":"turn.failed","error":{"message":"synthetic ';
  const end = '"}}';
  if (task === "partial-utf8-eof") {
    process.stdout.write(beginning);
    process.stdout.write(Buffer.from([0xef, 0xbf]));
  } else if (
    task === "split-replacement-failed" ||
    task === "split-invalid-utf8"
  ) {
    process.stdout.write(beginning);
    process.stdout.write(Buffer.from([0xef]));
    await new Promise((resolve) => setTimeout(resolve, 100));
    process.stdout.write(
      Buffer.from(
        task === "split-replacement-failed" ? [0xbf, 0xbd] : [0x28, 0xbd],
      ),
    );
    process.stdout.write(end + "\n");
  } else {
    const values = {
      "escaped-replacement-failed": "\\uFFFD",
      "literal-replacement-failed": "\uFFFD",
      "failed-no-lf": "failure",
    };
    process.stdout.write(
      beginning + values[task] + end + (task === "failed-no-lf" ? "" : "\n"),
    );
  }
  await new Promise((resolve) => process.stdout.write("", resolve));
  process.exit(0);
}

if (task === "native-command-item") {
  event("item.completed", {
    item: {
      id: "command",
      type: "command_execution",
      command: "/bin/true",
      aggregated_output: "",
      exit_code: 0,
      status: "completed",
    },
  });
}
if (task === "uncertain-write" || task === "timeout" || task === "cancel") {
  await writeFile(join(cwd, "scope.txt"), "interrupted synthetic edit");
}
if (task === "timeout" || task === "cancel") {
  process.on("SIGTERM", () => {});
  await new Promise((resolve) => setTimeout(resolve, 30_000));
}
if (task === "uncertain-write") process.exit(3);
if (task === "no-terminal") process.exit(0);
const badLines = {
  "malformed-line": "invalid JSON synthetic private raw error",
  "null-frame": "null",
  "scalar-frame": JSON.stringify("synthetic private raw error"),
  "number-frame": "7",
  "boolean-frame": "false",
  "array-frame": "[]",
  "missing-type-frame": JSON.stringify({
    detail: "synthetic private raw error",
  }),
  "numeric-type-frame": JSON.stringify({ type: 7 }),
};
if (Object.hasOwn(badLines, task)) console.log(badLines[task]);
if (task === "malformed-flood") console.log("null\n".repeat(1_000));
if (task === "stream-error") {
  event("error", { message: "synthetic private raw error" });
  process.exit(0);
}
if (task === "failed" || task === "failed-nonzero") {
  event("turn.failed", { error: { message: "synthetic private raw error" } });
  process.exit(task === "failed-nonzero" ? 1 : 0);
}
if (task === "oversized-stderr") console.error("x".repeat(120_000));
if (task === "oversized")
  message({ kind: "completed", extra: "x".repeat(120_000) });
else if (task === "malformed-final")
  message({ kind: "completed", threadId: "forged" });
else if (task === "partial-only") {
  /* Only commentary was emitted. */
} else if (task === "wrong-role") message({ kind: "review", findings: [] });
else if (task === "review") message({ kind: "review", findings: [] });
else if (task === "correction-forged")
  message({
    kind: "correction",
    worker: "model-selected-worker",
    responses: [
      {
        id: "required-finding",
        decision: "fixed",
        evidence: "synthetic raw evidence",
      },
    ],
  });
else if (task.startsWith("correction-"))
  message({
    kind: "correction",
    responses: [
      {
        id: "required-finding",
        decision: task.slice("correction-".length),
        evidence: "synthetic worker evidence",
      },
    ],
  });
else if (task.startsWith("recheck-"))
  message({
    kind: "recheck",
    findings: [
      {
        id: "required-finding",
        decision: task.slice("recheck-".length),
        evidence: "synthetic reviewer evidence",
      },
    ],
  });
else if (task.startsWith("conflict-wire:"))
  message(JSON.parse(task.slice("conflict-wire:".length)));
else if (task === "conflict")
  message({ kind: "resolution", unresolvedPaths: ["scope.txt"] });
else if (task === "blocker")
  message({
    kind: "blocker",
    question: {
      id: "q",
      generation: 1,
      text: "Which value?",
      consequence: "Changes the result.",
      recommendation: "Use 1.",
      affectedIds: ["F4"],
    },
  });
else message({ kind: "completed" });
const usage = {
  input_tokens: 248,
  cached_input_tokens: 37,
  cache_write_input_tokens: 5,
  output_tokens: 60,
  reasoning_output_tokens: 21,
};
if (task === "invalid-usage") usage.input_tokens = -1;
if (task === "partial-usage") delete usage.cache_write_input_tokens;
const scalarUsage = {
  "numeric-usage": 7,
  "boolean-usage": false,
  "string-usage": "bad",
};
if (task === "completed-no-lf")
  process.stdout.write(JSON.stringify({ type: "turn.completed", usage }));
else if (task === "omitted-usage") event("turn.completed");
else
  event("turn.completed", {
    usage: Object.hasOwn(scalarUsage, task)
      ? scalarUsage[task]
      : task === "missing-usage"
        ? {}
        : task === "null-usage"
          ? null
          : usage,
  });
if (task === "double-terminal") event("turn.completed", { usage });
if (task === "post-terminal-exit") process.exitCode = 4;
