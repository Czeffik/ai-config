import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const argv = process.argv.slice(2);
if (argv.includes("--help")) {
  console.log("  --effort <LEVEL>");
  process.exit(0);
}

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { task } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const context = JSON.parse(task.split("\n\n## Conflict input\n\n").at(-1));
const mode = "SCENARIO";
const cd = argv[argv.indexOf("--cd") + 1];

const config = await readFile(
  join(process.env.CODEX_HOME, "config.toml"),
  "utf8",
);
assert(config.includes(JSON.stringify(cd) + ' = "read"'));
assert.equal(
  await readFile(join(cd, "src/file"), "utf8"),
  "retain task behavior\n",
);
await assert.rejects(readFile(join(cd, "main-only"), "utf8"), {
  code: "ENOENT",
});
assert.equal(context.mainHistory.length, 2);
assert.equal(context.limits.outputBytes, 1024);

const common = {
  version: 1,
  source: "resolve-conflict",
  binding: context.binding,
  rationale: "Preserve the audited behavior",
  mainCommits: [mode === "unknown" ? "f".repeat(40) : context.binding.mainTip],
};
const result =
  mode === "question"
    ? {
        ...common,
        kind: "question",
        reason: "incompatible-business-rules",
        question: "Which audit rule applies?",
        consequence: "Audit output differs.",
        recommendation: "Keep both outputs.",
      }
    : {
        ...common,
        kind: "proposal",
        compatibility: "compatible",
        edits: [
          {
            path: mode === "outside" ? "main-only" : "src/file",
            operation: "replace",
            content:
              mode === "loses-main"
                ? "retain task behavior\n"
                : "retain task behavior\nretain main behavior\n",
          },
        ],
      };
const send = (payload) => console.log(JSON.stringify(payload));
send({ type: "thread.started", thread_id: "offline-conflict" });
send({ type: "turn.started" });
send({
  type: "item.completed",
  item: {
    id: "answer",
    type: "agent_message",
    phase: "final_answer",
    text: JSON.stringify({ result }),
  },
});
send({
  type: "turn.completed",
  usage: { input_tokens: 300, cached_input_tokens: 10, output_tokens: 100 },
});
