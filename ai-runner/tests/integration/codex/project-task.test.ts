import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import {
  taskLogin,
  taskTurn,
  createOfflineTaskTurn,
} from "../../../src/infrastructure/codex/project-task.js";
import {
  fakeTaskCodex,
  taskEvents,
} from "../../fixtures/codex/project-task.js";

vi.mock(import("node:fs/promises"), async (load) => {
  const files = await load();
  return { ...files, rm: vi.fn(files.rm) };
});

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
  // when: starting an approved turn
  expect(await fixture.turn(fixture.cwd, choice, prompt, schema, 3)).toEqual({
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
      "shell_tool",
    ]),
  );
  expect(observed.args).not.toContain("--ignore-rules");
  expect(observed.args).not.toContain("--sandbox");
  for (const key of ["CODEX_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL"])
    expect(observed.env).not.toHaveProperty(key);
  expect(observed.env.CODEX_HOME).toBe(join(fixture.home, ".codex"));
});

test("preflight ignores lookalike login executables and does not read ambient credentials", async (context) => {
  // given: an isolated home with a lookalike login executable but no private login file
  const fixture = fakeTaskCodex(context, { events: [] });

  // when: checking live prerequisites
  expect(await taskLogin()).toBe(false);

  // then: the executable has not been started
  expect(existsSync(join(fixture.home, "login-observed.json"))).toBe(false);
});

test("returns a sanitized error when the CLI definitively did not start", async (context) => {
  // given: a missing executable
  const fixture = fakeTaskCodex(context, { events: [] });
  rmSync(fixture.executable);
  // when: invoking the turn adapter
  const result = await fixture.turn(fixture.cwd, choice, prompt, schema, 3);
  // then: no usage or response is inferred
  expect(result).toEqual({
    sessionId: null,
    usage: null,
    answer: undefined,
    error: "Codex exec could not start.",
  });
});

test.for([
  { input_tokens: 2, cached_input_tokens: 3 },
  { output_tokens: 5, reasoning_output_tokens: 6 },
  { input_tokens: -1 },
  { output_tokens: "5" },
])(
  "rejects a completed turn with invalid counters %j",
  async (counters, context) => {
    // given: a valid answer followed by an invalid usage observation
    const events = [
      ...taskEvents({ steps: [] }).slice(0, -1),
      { type: "turn.completed", usage: counters },
    ];
    const fixture = fakeTaskCodex(context, { events });

    // when: decoding the completed turn
    const result = await fixture.turn(fixture.cwd, choice, prompt, schema, 3);

    // then: neither the response nor the invalid counters enter the task
    expect(result).toEqual({
      sessionId: "task-test-thread",
      usage: null,
      answer: undefined,
      error: "Codex exec returned invalid output.",
    });
  },
);

test("keeps missing counters unknown alongside a measured zero", async (context) => {
  // given: the provider reports only an output count
  const answer = { steps: [] };
  const events = [
    ...taskEvents(answer).slice(0, -1),
    { type: "turn.completed", usage: { output_tokens: 0 } },
  ];
  const fixture = fakeTaskCodex(context, { events });

  // when: reading usage from the stopped turn
  const result = await fixture.turn(fixture.cwd, choice, prompt, schema, 3);

  // then: no other counter is inferred
  expect(result).toEqual({
    sessionId: "task-test-thread",
    usage: {
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: 0,
      reasoningOutputTokens: null,
    },
    answer,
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
  const result = await fixture.turn(fixture.cwd, choice, prompt, schema, 3);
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
  const events: unknown[] = taskEvents({ steps: [] });
  events.splice(2, 0, {
    type: "item.completed",
    item: { type: "mcp_tool_call", id: "unexpected" },
  });
  const fixture = fakeTaskCodex(context, { events });
  // when: reading the stopped turn
  const result = await fixture.turn(fixture.cwd, choice, prompt, schema, 3);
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
  const result = await fixture.turn(fixture.cwd, choice, prompt, schema, 3);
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
  const result = await fixture.turn(fixture.cwd, choice, prompt, schema, 3);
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
  const result = await fixture.turn(fixture.cwd, choice, prompt, schema, 3);
  // then: only the fixed diagnostic category is returned
  expect(result).toEqual({
    sessionId: null,
    usage: null,
    answer: undefined,
    error: "Codex exec rejected the selected model or reasoning effort.",
  });
});

test("classifies a response schema refusal without exposing provider text", async (context) => {
  // given: a provider failure with a structured error code and private detail
  const fixture = fakeTaskCodex(context, {
    events: [
      {
        type: "turn.failed",
        error: {
          message: JSON.stringify({
            code: "invalid_json_schema",
            detail: "synthetic private schema detail",
          }),
        },
      },
    ],
    status: 1,
  });

  // when: settling the failed process
  const result = await fixture.turn(fixture.cwd, choice, prompt, schema, 3);

  // then: only the fixed diagnostic category is returned
  expect(result).toEqual({
    sessionId: null,
    usage: null,
    answer: undefined,
    error: "Codex exec response schema was rejected.",
  });
});

test("enables native file changes only for the exact writable paths", async (context) => {
  // given: a stopped writer reporting a native file change
  const answer = { kind: "complete" };
  const events: unknown[] = taskEvents(answer);
  const file = {
    id: "file-change",
    type: "file_change",
    changes: [{ path: "test/new.js", kind: "add" }],
    status: "completed",
  };
  events.splice(
    2,
    0,
    { type: "item.started", item: { ...file, status: "in_progress" } },
    { type: "item.completed", item: file },
  );
  const fixture = fakeTaskCodex(context, { events });
  mkdirSync(join(fixture.cwd, "test"));
  const turn = createOfflineTaskTurn(fixture.executable, fixture.home);

  // when: the same tool observation is returned in a review and a writer turn
  expect(
    (await turn(fixture.cwd, choice, prompt, schema, 3)).answer,
  ).toBeUndefined();
  expect(
    (await turn(fixture.cwd, choice, prompt, schema, 3, ["test/new.js"]))
      .answer,
  ).toEqual(answer);

  // then: only the writer's exact file receives write access and shell tools stay disabled
  const args = fixture.observation().args;
  expect(args.find((arg) => arg.startsWith("permissions="))).toContain(
    `${JSON.stringify(join(realpathSync(fixture.cwd), "test/new.js"))}="write"`,
  );
  expect(args[args.indexOf("shell_tool") - 1]).toBe("--disable");
  expect(
    (await turn(fixture.cwd, choice, prompt, schema, 3, ["test/other.js"]))
      .answer,
  ).toBeUndefined();
});

test.for([
  "unsettled",
  "different file change",
  "duplicate completion",
] as const)(
  "rejects a stopped writer's %s while retaining counters",
  async (problem, context) => {
    // given: an approved file change without one matching completion
    const item = {
      id: "patch",
      type: "file_change",
      changes: [{ path: "src.js", kind: "update" }],
    };
    const events: unknown[] = taskEvents({ kind: "complete" });
    events.splice(2, 0, {
      type: "item.started",
      item: { ...item, status: "in_progress" },
    });
    if (problem !== "unsettled") {
      const completed = {
        type: "item.completed",
        item: {
          ...item,
          status: "completed",
          changes:
            problem === "different file change"
              ? [{ path: "src.js", kind: "delete" }]
              : item.changes,
        },
      };
      events.splice(3, 0, completed);
      if (problem === "duplicate completion") events.splice(4, 0, completed);
    }
    const fixture = fakeTaskCodex(context, { events });

    // when: settling the writer's output stream
    const result = await fixture.turn(fixture.cwd, choice, prompt, schema, 3, [
      "src.js",
    ]);

    // then: completed usage stands on its own and the role answer is refused
    expect(result).toEqual({
      sessionId: "task-test-thread",
      usage,
      answer: undefined,
      error: "Codex exec returned invalid output.",
    });
  },
);

test("does not start an unverified ChatGPT writer", async (context) => {
  // given: a lookalike login and executable under the ambient home
  const fixture = fakeTaskCodex(context, {
    events: taskEvents({ kind: "complete" }),
  });
  mkdirSync(join(fixture.cwd, "test"));

  // when: asking for a writer turn through the real integration
  const result = await taskTurn(fixture.cwd, choice, prompt, schema, 3, [
    "test/new.js",
  ]);

  // then: the fake executable cannot acquire writer authority
  expect(result.answer).toBeUndefined();
  expect(result.error).toContain("Pinned Codex isolation");
  expect(existsSync(join(fixture.home, "observed.json"))).toBe(false);
});

test("keeps the previous preparation after an interrupted reservation", async (context) => {
  // given: a prior reserved scratch directory with evidence of a partial preparation
  const fixture = fakeTaskCodex(context, {
    events: taskEvents({ kind: "complete" }),
  });
  const scratch = `${realpathSync(fixture.cwd)}-codex`;
  mkdirSync(scratch, { mode: 0o700 });
  const evidence = join(scratch, "owner-evidence.json");
  writeFileSync(evidence, "synthetic interrupted attempt");

  // when: another production turn is asked to prepare against the same projection
  const result = await taskTurn(fixture.cwd, choice, prompt, schema, 3, [
    "src.js",
  ]);

  // then: it neither reuses nor deletes the recorded scratch
  expect(result.error).toBe("Could not prepare Codex exec.");
  expect(readFileSync(evidence, "utf8")).toBe("synthetic interrupted attempt");
  expect(existsSync(join(fixture.home, "observed.json"))).toBe(false);
});

test.for(["preparation", "completed turn"] as const)(
  "keeps scratch and rejects the reservation when Codex cleanup after %s fails",
  async (phase, context) => {
    // given: an offline writer and a failure at the filesystem removal boundary
    const fixture = fakeTaskCodex(context, {
      events: taskEvents({ kind: "complete" }),
    });
    const failingSchema = {
      toJSON() {
        throw Error("Synthetic setup failure.");
      },
    };
    let scratch: string | undefined;
    vi.mocked(rm).mockImplementationOnce(async (path) => {
      if (typeof path === "string") scratch = path;
      throw Error("Synthetic private filesystem detail.");
    });

    try {
      // when: settling a turn whose scratch cannot be removed
      const observed = fixture.turn(
        fixture.cwd,
        choice,
        prompt,
        phase === "preparation" ? failingSchema : schema,
        3,
        ["src.js"],
      );

      // then: a rejection preserves the scratch without exposing raw filesystem errors
      await expect(observed).rejects.toThrow(
        /^Could not confirm Codex exec scratch cleanup\.$/,
      );
      expect(scratch && existsSync(scratch)).toBe(true);
      expect(existsSync(join(fixture.home, "observed.json"))).toBe(
        phase === "completed turn",
      );
      expect(existsSync(join(fixture.cwd, "src.js"))).toBe(false);
    } finally {
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
  },
);

test(
  "the launcher reaps the native group after sudden loss of the runner",
  { timeout: 9000 },
  async (context) => {
    // given: an independent runner process owns a launcher and blocked fixture turn
    const fixture = fakeTaskCodex(context, {
      events: taskEvents({ kind: "complete" }),
      stall: true,
    });
    const launcher = fileURLToPath(
      new URL(
        "../../../src/infrastructure/codex/project-task-launcher.ts",
        import.meta.url,
      ),
    );
    const schemaFile = join(fixture.home, "schema.json");
    writeFileSync(schemaFile, JSON.stringify(schema));
    const runner = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import { spawn } from "node:child_process";
    const [launcher, native, schema] = process.argv.slice(1);
    const child = spawn(process.execPath, [launcher, "", native, "exec", "--output-schema", schema], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore", "ipc"],
    });
    child.stdin.end("synthetic interrupted writer");
  `,
        "--",
        launcher,
        fixture.executable,
        schemaFile,
      ],
      {
        cwd: fixture.cwd,
        env: { HOME: fixture.home, PATH: "/usr/bin:/bin" },
        stdio: "ignore",
      },
    );
    const closed = once(runner, "close");
    let nativePid: number | undefined;
    const hasExited = () => {
      try {
        process.kill(-nativePid!, 0);
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ESRCH";
      }
    };
    try {
      await expect
        .poll(() => existsSync(join(fixture.home, "observed.json")), {
          timeout: 4000,
        })
        .toBe(true);
      nativePid = fixture.observation().pid;
      expect(hasExited()).toBe(false);

      // when: the runner is killed before its turn settles
      expect(runner.kill("SIGKILL")).toBe(true);
      await closed;

      // then: closing the IPC pipe stops and reaps the native process group
      await expect.poll(hasExited, { timeout: 3000 }).toBe(true);
    } finally {
      if (runner.exitCode === null && runner.signalCode === null)
        runner.kill("SIGKILL");
      await closed;
      if (nativePid !== undefined && !hasExited())
        process.kill(-nativePid, "SIGKILL");
    }
  },
);
