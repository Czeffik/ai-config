import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, type TestContext } from "vitest";
import { createOfflineTaskTurn } from "../../../src/infrastructure/codex/project-task.js";

const fake = `
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const script = JSON.parse(fs.readFileSync(path.join(process.env.HOME, 'script.json'), 'utf8'));
if (args.includes('login') && args.includes('status')) {
  fs.writeFileSync(path.join(process.env.HOME, 'login-observed.json'), 'started');
  process.stderr.write(script.login ?? 'Logged in using ChatGPT\\n');
} else {
  const schemaFile = args[args.indexOf('--output-schema') + 1];
  const prompt = fs.readFileSync(0, 'utf8');
  fs.writeFileSync(path.join(process.env.HOME, 'observed.json'), JSON.stringify({
    pid: process.pid, cwd: process.cwd(), args, schemaFile, prompt,
    schema: JSON.parse(fs.readFileSync(schemaFile, 'utf8')),
    env: process.env,
  }));
  process.stdout.write(script.events.map(event => JSON.stringify(event)).join('\\n') + '\\n');
  if (script.overflow) process.stderr.write('SYNTHETIC-SECRET'.repeat(250000));
  if (script.stderr) process.stderr.write(script.stderr);
  process.exitCode = script.status ?? 0;
  if (script.stall) setInterval(() => {}, 1000);
}
`;

export const taskUsage = {
  input_tokens: 31,
  cached_input_tokens: 7,
  output_tokens: 5,
};

export const taskEvents = (answer: unknown) => [
  { type: "thread.started", thread_id: "task-test-thread" },
  { type: "turn.started" },
  {
    type: "item.completed",
    item: { id: "answer", type: "agent_message", text: JSON.stringify(answer) },
  },
  { type: "turn.completed", usage: taskUsage },
];

type Script = Readonly<{
  login?: string;
  events: readonly unknown[];
  status?: number;
  stderr?: string;
  stall?: boolean;
  overflow?: boolean;
}>;

export function fakeTaskCodex(context: TestContext, script: Script) {
  const home = mkdtempSync(join(tmpdir(), "ai-runner-task-codex-test-"));
  context.onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  vi.stubEnv("HOME", home);
  vi.stubEnv("CODEX_HOME", join(home, "unused-code-home"));
  vi.stubEnv("OPENAI_API_KEY", "synthetic-openai-key");
  vi.stubEnv("CODEX_API_KEY", "synthetic-codex-key");
  vi.stubEnv("OPENAI_BASE_URL", "http://unexpected.invalid");
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const executable = join(bin, "codex");
  writeFileSync(executable, `#!${process.execPath}\n${fake}`, { mode: 0o700 });
  writeFileSync(join(home, "script.json"), JSON.stringify(script));
  const cwd = join(home, "project");
  mkdirSync(cwd);
  return {
    cwd,
    home,
    executable,
    turn: createOfflineTaskTurn(executable, home),
    observation: () =>
      JSON.parse(readFileSync(join(home, "observed.json"), "utf8")) as {
        pid: number;
        cwd: string;
        args: string[];
        schemaFile: string;
        prompt: string;
        schema: unknown;
        env: NodeJS.ProcessEnv;
      },
  };
}
