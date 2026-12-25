import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const argv = process.argv.slice(2);
if (argv.includes("--help")) {
  console.log("  --effort <LEVEL>");
  process.exit(0);
}

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const prompt = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const cwd = argv[argv.indexOf("--cd") + 1];
const { thread, result } = JSON.parse(
  await readFile(join(cwd, "fixture-response.json"), "utf8"),
);
await writeFile(
  join(process.env.CODEX_HOME, "role-prompt.json"),
  JSON.stringify({ ...prompt, task: JSON.parse(prompt.task) }),
);
const event = (type, fields) =>
  console.log(JSON.stringify({ type, ...fields }));
event("thread.started", { thread_id: thread });
event("turn.started");
event("item.completed", {
  item: {
    id: "fixture-answer",
    type: "agent_message",
    phase: "final_answer",
    text: JSON.stringify({ result }),
  },
});
event("turn.completed", {
  usage: { input_tokens: 18, output_tokens: 8 },
});
