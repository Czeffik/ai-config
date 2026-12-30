import {
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  taskLogin,
  taskTurn,
} from "../../../src/infrastructure/codex/project-task.js";
import {
  fakeTaskCodex,
  taskEvents,
} from "../../fixtures/codex/project-task.js";

const choice = { model: "project-test-model", effort: "low" } as const;
const prompt = "Inspect the project guidance and return the plan.";
const schema = { type: "object", additionalProperties: false, properties: {} };
const usage = {
  inputTokens: 31,
  cachedInputTokens: 7,
  outputTokens: 5,
  reasoningOutputTokens: null,
};

test("runs a fresh read-only ChatGPT turn in the snapshot without touching source files", async (context) => {
  // given: an isolated login, project schema sentinel and a turn that reads files
  const answer = { steps: ["inspect source"] };
  const fixture = fakeTaskCodex(context, { events: taskEvents(answer) });
  const sentinel = join(fixture.cwd, "answer.json");
  writeFileSync(sentinel, "checked-in content");
  // when: checking login and starting an approved turn
  expect(taskLogin()).toBe(true);
  expect(await taskTurn(fixture.cwd, choice, prompt, schema, 3)).toEqual({
    sessionId: "task-test-thread",
    usage,
    answer,
  });
  // then: the process receives the exact request, narrow permissions and no ambient credentials
  const observed = fixture.observation();
  expect(realpathSync(observed.cwd)).toBe(realpathSync(fixture.cwd));
  expect(observed.prompt).toBe(prompt);
  expect(observed.schema).toEqual(schema);
  expect(readFileSync(sentinel, "utf8")).toBe("checked-in content");
  expect(existsSync(observed.schemaFile)).toBe(false);
  expect(observed.args).toEqual(
    expect.arrayContaining([
      "exec",
      "--ignore-user-config",
      "--ephemeral",
      "--skip-git-repo-check",
      "--json",
      "--model",
      choice.model,
      'model_reasoning_effort="low"',
      'model_provider="openai"',
      'forced_login_method="chatgpt"',
      'default_permissions="runner-role"',
      'approval_policy="never"',
      'web_search="disabled"',
      'agents={"enabled"=false}',
      "--enable",
      "shell_tool",
    ]),
  );
  expect(observed.args.find((arg) => arg.startsWith("permissions="))).toEqual(
    expect.stringContaining(
      `":root"="deny",":minimal"="read",":slash_tmp"="deny",":tmpdir"="deny",${JSON.stringify(realpathSync(fixture.cwd))}="read"`,
    ),
  );
  expect(observed.args.find((arg) => arg.startsWith("permissions="))).toContain(
    '"network"={"enabled"=false}',
  );
  const disabled = observed.args.flatMap((arg, index) =>
    arg === "--disable" ? [observed.args[index + 1]] : [],
  );
  expect(disabled).toEqual(
    expect.arrayContaining([
      "apps",
      "hooks",
      "plugins",
      "multi_agent",
      "multi_agent_v2",
      "config_tools",
      "shell_snapshot",
      "skill_mcp_dependency_install",
    ]),
  );
  expect(observed.args).not.toContain("--ignore-rules");
  expect(observed.args).not.toContain("--sandbox");
  for (const key of [
    "CODEX_HOME",
    "CODEX_API_KEY",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
  ])
    expect(observed.env).not.toHaveProperty(key);
});

test("requires an exact ChatGPT login status and handles a missing executable", (context) => {
  // given: a status response identifying an API-key login
  const fixture = fakeTaskCodex(context, {
    events: [],
    login: "Logged in using an API key\n",
  });
  // when: checking login with and without the CLI
  expect(taskLogin()).toBe(false);
  rmSync(fixture.executable);
  // then: the absent executable is a refusal as well
  expect(taskLogin()).toBe(false);
});

test("returns a sanitized error when the CLI definitively did not start", async (context) => {
  // given: a missing executable
  const fixture = fakeTaskCodex(context, { events: [] });
  rmSync(fixture.executable);
  // when: invoking the turn adapter
  const result = await taskTurn(fixture.cwd, choice, prompt, schema, 3);
  // then: no usage or response is inferred
  expect(result).toEqual({
    sessionId: null,
    usage: null,
    answer: undefined,
    error: "Codex exec could not start.",
  });
});

test("preserves observed usage and suppresses raw errors on a stopped failed turn", async (context) => {
  // given: authentic-shaped counters from a nonzero process
  const fixture = fakeTaskCodex(context, {
    events: taskEvents({ steps: [] }),
    status: 1,
    stderr: "Bearer synthetic-secret",
  });
  // when: awaiting exit
  const result = await taskTurn(fixture.cwd, choice, prompt, schema, 3);
  // then: there is no usable answer and diagnostics contain no provider output
  expect(result).toEqual({
    sessionId: "task-test-thread",
    usage,
    answer: undefined,
    error: "Codex exec failed.",
  });
});

test("refuses an unexpected tool while preserving the completed turn counters", async (context) => {
  // given: otherwise valid JSONL containing an unapproved tool event
  const events = taskEvents({ steps: [] });
  events.splice(2, 0, {
    type: "item.completed",
    item: { type: "mcp_tool_call", id: "unexpected" },
  });
  const fixture = fakeTaskCodex(context, { events });
  // when: reading the stopped turn
  const result = await taskTurn(fixture.cwd, choice, prompt, schema, 3);
  // then: raw output cannot be accepted as a role response
  expect(result).toEqual({
    sessionId: "task-test-thread",
    usage,
    answer: undefined,
    error: "Codex exec returned invalid output.",
  });
});

test("terminates a stalled turn at its invocation deadline", async (context) => {
  // given: a child that continues running after the protocol turn completes
  const fixture = fakeTaskCodex(context, {
    events: taskEvents({ steps: [] }),
    stall: true,
  });
  // when: the process passes the granted deadline
  const result = await taskTurn(fixture.cwd, choice, prompt, schema, 1);
  // then: the stopped reservation has usage and a timeout error
  expect(result).toEqual({
    sessionId: "task-test-thread",
    usage,
    answer: undefined,
    error: "Codex exec timed out.",
  });
  expect(existsSync(fixture.observation().schemaFile)).toBe(false);
});

test("bounds combined native output and returns a sanitized stopped error", async (context) => {
  // given: a child that emits a complete turn followed by excessive stderr
  const fixture = fakeTaskCodex(context, {
    events: taskEvents({ steps: [] }),
    overflow: true,
  });
  // when: the combined pipes hit their byte limit
  const result = await taskTurn(fixture.cwd, choice, prompt, schema, 3);
  // then: the output limit prevents a usable result and leaks no original diagnostics
  expect(result).toEqual({
    sessionId: "task-test-thread",
    usage,
    answer: undefined,
    error: "Codex exec exceeded its output limit.",
  });
});

test("classifies a model refusal without exposing provider text", async (context) => {
  // given: a refusal and a private hint in the provider event
  const fixture = fakeTaskCodex(context, {
    events: [
      {
        type: "error",
        message:
          "The selected model is not supported. Private hint: synthetic-secret",
      },
    ],
    status: 1,
  });
  // when: settling the failed process
  const result = await taskTurn(fixture.cwd, choice, prompt, schema, 3);
  // then: only the fixed diagnostic category is returned
  expect(result).toEqual({
    sessionId: null,
    usage: null,
    answer: undefined,
    error: "Codex exec rejected the selected model or reasoning effort.",
  });
});
