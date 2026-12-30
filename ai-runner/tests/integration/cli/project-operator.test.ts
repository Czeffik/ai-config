import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  renameSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { planReference, recordTask } from "../../../src/domain/project-flow.js";
import { projectSettingsReference } from "../../../src/infrastructure/config/project-operator-binding.js";
import {
  taskWriter,
  loadTask,
} from "../../../src/infrastructure/config/project-state.js";
import { hash } from "../../../src/infrastructure/config/repository.js";
import {
  decodeOperatorRequest,
  operatorExamples,
  validateOperatorResponse,
  type OperatorEffect,
  type OperatorResponse,
} from "../../../src/interfaces/cli/task-operator-contract.js";
import {
  projectCheckpoints,
  replaceTaskSnapshot,
} from "../../fixtures/project-checkpoint.js";
import { projectCli } from "../../fixtures/project-cli.js";

const checkout = resolve("..");

function install(f: ReturnType<typeof projectCli>) {
  const cwd = join(f.root, "Unrelated working directory");
  mkdirSync(cwd);
  function lifecycle(script: string, ...args: string[]) {
    return spawnSync(
      "/bin/bash",
      [join(checkout, script), "skill", "ai-runner", "--home", f.home, ...args],
      { cwd, encoding: "utf8", timeout: 5000 },
    );
  }
  return { cwd, lifecycle };
}

function installedHelper(home: string, client: "codex" | "claude") {
  const path = join(
    home,
    client === "codex" ? ".agents" : ".claude",
    "skills/ai-runner/SKILL.md",
  );
  const source =
    client === "codex"
      ? readFileSync(`${path}.ai-config`, "utf8").split("\n")[0]!
      : realpathSync(path);
  const body = readFileSync(source, "utf8");
  expect(body).toMatch(/^disable-model-invocation: true$/mu);
  expect(
    readFileSync(join(dirname(path), "agents/openai.yaml"), "utf8"),
  ).toMatch(/^  allow_implicit_invocation: false$/mu);
  const helper = /\[Task helper\]\(([^)]+)\)/u.exec(body)?.[1];
  const operations = /\[Operations\]\(([^)]+)\)/u.exec(body)?.[1];
  expect(helper).toBe("../../bin/ai-runner-task");
  expect(operations).toBe("references/operations.md");
  const installed = join(dirname(path), operations!);
  expect(realpathSync(installed)).toBe(resolve(dirname(source), operations!));
  const examples = readFileSync(installed, "utf8");
  expect(examples).toContain("[Task helper](../../../bin/ai-runner-task)");
  const documented = [
    ...examples.matchAll(
      /^### Helper operation `([^`]+)`(?: for a pinned task)?\s+```json\n([^\n]+)\n```/gmu,
    ),
  ].map(([, operation, json]) => {
    const request = decodeOperatorRequest(JSON.parse(json!));
    expect(request.operation).toBe(operation);
    return request;
  });
  expect(documented).toEqual(operatorExamples);
  expect(examples).toContain('"$HELPER" < "$REQUEST"');
  expect(examples).toContain('"$HELPER" --owner < "$REQUEST"');
  return { path: resolve(dirname(source), helper!), documented };
}

function helperRun(
  f: ReturnType<typeof projectCli>,
  cwd: string,
  path: string,
  request: unknown,
  args: string[] = [],
) {
  const child = spawn(path, args, {
    cwd,
    env: { HOME: f.home, PATH: join(f.root, "Untrusted PATH") },
    detached: true,
  });
  return new Promise<{ status: number | null; response: OperatorResponse }>(
    (resolve, reject) => {
      let output = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (value: string) => {
        output += value;
      });
      child.stdin.on("error", () => {
        /* An argument refusal may close stdin. */
      });
      const timeout = setTimeout(() => child.kill("SIGKILL"), 8000);
      child.on("error", reject);
      child.on("close", (status) => {
        clearTimeout(timeout);
        try {
          resolve({
            status,
            response: validateOperatorResponse(JSON.parse(output)),
          });
        } catch {
          reject(
            Error(`Expected structured helper output, received ${output}`),
          );
        }
      });
      child.stdin.end(
        typeof request === "string" ? request : JSON.stringify(request),
      );
    },
  );
}

it(
  "publishes and removes the explicit operator skill in both installed clients",
  { timeout: 10_000 },
  ({ onTestFinished }) => {
    const f = projectCli();
    onTestFinished(f.dispose);
    const { lifecycle } = install(f);
    const preview = lifecycle("install.sh");
    expect(preview.stderr).toBe("");
    expect(preview.status).toBe(0);
    expect(existsSync(join(f.home, ".agents/skills/ai-runner"))).toBe(false);
    expect(lifecycle("install.sh", "--apply").status).toBe(0);
    for (const client of ["codex", "claude"] as const)
      expect(installedHelper(f.home, client).path).toBe(
        join(checkout, "bin/ai-runner-task"),
      );
    expect(lifecycle("update.sh").status).toBe(0);
    expect(lifecycle("update.sh", "--apply").status).toBe(0);
    expect(lifecycle("remove.sh").status).toBe(0);
    expect(existsSync(join(f.home, ".agents/skills/ai-runner/SKILL.md"))).toBe(
      true,
    );
    expect(lifecycle("remove.sh", "--apply").status).toBe(0);
    expect(existsSync(join(f.home, ".agents/skills/ai-runner/SKILL.md"))).toBe(
      false,
    );
    expect(existsSync(join(f.home, ".claude/skills/ai-runner/SKILL.md"))).toBe(
      false,
    );
  },
);

function operatorFixture(f: ReturnType<typeof projectCli>) {
  const { cwd, lifecycle } = install(f);
  expect(lifecycle("install.sh", "--apply").status).toBe(0);
  const home = join(f.root, "A separate task home");
  mkdirSync(home, { mode: 0o700 });
  const config = join(f.root, "A separate recipe.json");
  f.configure();
  copyFileSync(join(f.repo, ".ai-runner.json"), config);
  const { base, settings, seed } = projectCheckpoints(f, home, config);
  const fakeBin = join(f.root, "Untrusted PATH");
  mkdirSync(fakeBin);
  const marker = join(f.root, "picked fake runtime");
  for (const name of ["ai-runner", "node"])
    writeFileSync(join(fakeBin, name), `#!/bin/bash\n: > '${marker}'\n`, {
      mode: 0o700,
    });
  return { cwd, home, config, base, settings, seed, marker, fixture: f };
}

for (const client of ["codex", "claude"] as const)
  describe(`installed ${client} operations`, () => {
    let f: ReturnType<typeof operatorFixture>;
    beforeAll(() => {
      f = operatorFixture(projectCli());
    });
    afterAll(() => f?.fixture.dispose());
    for (const [index, example] of operatorExamples.entries())
      it(
        `executes the documented ${example.operation} helper operation${
          example.operation === "preview" && "task" in example
            ? " for a pinned task"
            : ""
        }`,
        { timeout: 10_000 },
        async () => {
          const { fixture, cwd, config, home, base, settings, seed, marker } =
            f;
          const helper = installedHelper(fixture.home, client);
          const documented = helper.documented[index]!;
          const checkpoint =
            "task" in documented
              ? seed(
                  documented.operation === "accept"
                    ? "ready"
                    : documented.operation === "execute" ||
                        documented.operation === "resume"
                      ? "approved"
                      : "reviewed",
                )
              : undefined;
          const request = decodeOperatorRequest({
            ...documented,
            ...("project" in documented ? { project: fixture.repo, home } : {}),
            ...("config" in documented ? { config } : {}),
            ...(checkpoint ? { task: checkpoint.task } : {}),
            ...("expect" in documented
              ? {
                  expect: {
                    ...checkpoint?.expect,
                    ...("base" in documented.expect
                      ? { base, settings: projectSettingsReference(settings) }
                      : {}),
                  },
                }
              : {}),
          });
          const { response } = await helperRun(
            fixture,
            cwd,
            helper.path,
            request,
          );
          expect(response).toMatchObject({
            operation: request.operation,
            launch: {
              launcher: join(checkout, "bin/ai-runner"),
              node: realpathSync(process.execPath),
            },
          });
          if (response.kind === "error") throw Error(JSON.stringify(response));
          expect(response.launch.argv).toEqual(["--task-helper-v1", "inspect"]);
          if ("expect" in request) {
            expect(response).toMatchObject({
              kind: "decision-required",
              target: request,
            });
          } else {
            expect(response.kind).toBe("result");
            if (response.kind !== "result")
              throw Error(JSON.stringify(response));
            if (request.operation !== "help")
              expect(response.taskArgv).toEqual([
                "--json",
                "--home",
                home,
                "task",
                request.operation,
                ...(request.operation === "preview" ? ["--recipe"] : []),
                ...(request.operation !== "preview" && "task" in request
                  ? [request.task]
                  : []),
                ...("config" in request ? ["--config", config] : []),
              ]);
            if (
              request.operation === "doctor" ||
              request.operation === "preview"
            )
              expect(response.data).toMatchObject({
                repo: fixture.repo,
                base,
                ...settings,
              });
            if (request.operation === "preview" && request.task)
              expect(response.data).toMatchObject({
                task: request.task,
                settings: projectSettingsReference(settings),
              });
            if (request.operation === "list")
              expect(
                Array.isArray(response.data) &&
                  response.data.every(
                    (row: { repo: string }) => row.repo === fixture.repo,
                  ),
              ).toBe(true);
            if (
              request.operation === "status" ||
              request.operation === "report"
            )
              expect(response.data).toMatchObject({
                id: request.task,
                repo: fixture.repo,
                ...checkpoint?.expect,
              });
          }
          expect(existsSync(join(fixture.home, "call-0"))).toBe(false);
          expect(existsSync(marker)).toBe(false);
        },
      );
  });

it(
  "refuses obsolete task snapshots through helper v1 without requesting owner confirmation",
  { timeout: 10_000 },
  async ({ onTestFinished }) => {
    // given: an unpinned ready task alongside a current pinned task
    const f = projectCli();
    onTestFinished(f.dispose);
    const test = operatorFixture(f);
    const obsolete = test.seed("ready");
    const current = test.seed("ready");
    replaceTaskSnapshot(obsolete.directory, {
      ...loadTask(obsolete.directory),
      launcher: undefined,
    });
    const files = readdirSync(obsolete.directory);
    const database = join(obsolete.directory, "task.sqlite");
    const bytes = readFileSync(database);
    const helper = installedHelper(f.home, "codex").path;
    const target = { version: 1, project: f.repo, home: test.home } as const;

    // when: the helper selects the obsolete task for reading or acceptance
    for (const operation of ["preview", "status", "report", "accept"]) {
      // then: the version 1 response identifies the unsupported snapshot
      const result = await helperRun(f, test.cwd, helper, {
        ...target,
        operation,
        task: obsolete.task,
        ...(operation === "accept" ? { expect: obsolete.expect } : {}),
      });
      expect(result).toMatchObject({
        status: 1,
        response: {
          version: 1,
          kind: "error",
          code: "store",
          message: expect.stringContaining("Unsupported task snapshot format"),
        },
      });
    }
    // and: the scoped list includes the current task only
    const listed = await helperRun(f, test.cwd, helper, {
      ...target,
      operation: "list",
    });
    expect(listed.response).toMatchObject({
      kind: "result",
      version: 1,
      data: [{ id: current.task }],
    });
    expect(readdirSync(obsolete.directory)).toEqual(files);
    expect(readFileSync(database)).toEqual(bytes);
    expect(existsSync(test.marker)).toBe(false);
    expect(existsSync(join(f.home, "call-0"))).toBe(false);
  },
);

it(
  "refuses a recipe preview or revision when the task launcher pin cannot be verified",
  { timeout: 10_000 },
  async ({ onTestFinished }) => {
    const f = projectCli();
    onTestFinished(f.dispose);
    const test = operatorFixture(f);
    const checkpoint = test.seed("reviewed");
    let ref: string;
    {
      using writer = taskWriter(checkpoint.directory, false);
      const task = loadTask(checkpoint.directory);
      const invalid = {
        ...task,
        launcher: { ...task.launcher, digest: "sha256:" + "0".repeat(64) },
      };
      ref = planReference(invalid, hash);
      writer.save({ ...invalid, ref });
    }
    const helper = installedHelper(f.home, "codex").path;
    const target = {
      version: 1,
      project: f.repo,
      home: test.home,
      config: test.config,
      task: checkpoint.task,
    } as const;
    expect(
      (
        await helperRun(f, test.cwd, helper, {
          ...target,
          operation: "preview",
        })
      ).response,
    ).toMatchObject({ kind: "error", code: "preflight" });
    expect(
      (
        await helperRun(f, test.cwd, helper, {
          ...target,
          operation: "revise",
          text: "Include the empty case.",
          expect: {
            ...checkpoint.expect,
            ref,
            base: test.base,
            settings: projectSettingsReference(test.settings),
          },
        })
      ).response,
    ).toMatchObject({ kind: "error", code: "preflight" });
    expect(loadTask(checkpoint.directory).history).toHaveLength(
      checkpoint.expect.generation,
    );
    expect(existsSync(join(f.home, "call-0"))).toBe(false);
  },
);

function planRequest(test: ReturnType<typeof operatorFixture>) {
  return {
    version: 1,
    project: test.fixture.repo,
    home: test.home,
    config: test.config,
    operation: "plan",
    text: "Update the reader.",
    expect: {
      base: test.base,
      settings: projectSettingsReference(test.settings),
    },
  } as const;
}

it(
  "declines owner mode without a terminal and refuses unsafe extra arguments",
  { timeout: 10_000 },
  async ({ onTestFinished }) => {
    const f = projectCli();
    onTestFinished(f.dispose);
    const test = operatorFixture(f);
    const request = planRequest(test);
    const helper = installedHelper(f.home, "codex").path;
    expect(
      await helperRun(f, test.cwd, helper, request, ["--live"]),
    ).toMatchObject({ status: 2, response: { kind: "error", code: "usage" } });
    expect(
      (await helperRun(f, test.cwd, helper, request, ["--owner"])).response,
    ).toMatchObject({ kind: "decision-required", target: request });
    expect(existsSync(join(f.home, "call-0"))).toBe(false);
  },
);

for (const [label, invalid] of [
  ["malformed JSON", () => "{syntax error"],
  [
    "duplicate JSON keys",
    () => '{"version":1,"operation":"help","operation":"help"}',
  ],
  [
    "duplicate nested JSON keys with escaped spelling",
    (request: ReturnType<typeof planRequest>) =>
      JSON.stringify(request).replace(
        '"expect":{',
        '"expect":{"\\u0062ase":"ignored",',
      ),
  ],
  [
    "model-supplied authority",
    (request: ReturnType<typeof planRequest>) => ({ ...request, owner: true }),
  ],
  [
    "unsupported operations",
    (request: ReturnType<typeof planRequest>) => ({
      ...request,
      operation: "run",
    }),
  ],
] as const)
  it(
    `refuses ${label} without starting a model`,
    { timeout: 10_000 },
    ({ onTestFinished }) => {
      const f = projectCli();
      onTestFinished(f.dispose);
      const test = operatorFixture(f);
      const helper = installedHelper(f.home, "codex").path;
      return helperRun(f, test.cwd, helper, invalid(planRequest(test))).then(
        (result) => {
          expect(result).toMatchObject({
            status: 2,
            response: { kind: "error" },
          });
          expect(existsSync(join(f.home, "call-0"))).toBe(false);
        },
      );
    },
  );

it("refuses unavailable, renamed, non-executable and mismatched helper builds", async ({
  onTestFinished,
}) => {
  const f = projectCli();
  onTestFinished(f.dispose);
  const { cwd, lifecycle } = install(f);
  expect(lifecycle("install.sh", "--apply").status).toBe(0);
  const installed = installedHelper(f.home, "claude").path;
  const copy = join(f.root, "A different checkout");
  const localHelper = join(copy, "bin/ai-runner-task");
  const request = { version: 1, operation: "help" };
  mkdirSync(dirname(localHelper), { recursive: true });
  expect(spawnSync(localHelper, []).error).toMatchObject({ code: "ENOENT" });
  copyFileSync(installed, localHelper);
  chmodSync(localHelper, 0o600);
  expect(spawnSync(localHelper, []).error).toMatchObject({ code: "EACCES" });
  chmodSync(localHelper, 0o700);
  const renamed = join(copy, "bin/task-helper");
  renameSync(localHelper, renamed);
  expect((await helperRun(f, cwd, renamed, request)).response).toMatchObject({
    code: "build-unavailable",
  });
  renameSync(renamed, localHelper);
  for (const member of [
    "bin/ai-runner",
    "ai-runner/.nvmrc",
    "ai-runner/scripts/task-helper-build.mjs",
    "ai-runner/dist/task-helper.bind",
    "ai-runner/dist/task-helper.manifest",
  ]) {
    const output = join(copy, member);
    mkdirSync(dirname(output), { recursive: true });
    copyFileSync(join(checkout, member), output);
  }
  // The trusted build receipt covers the helper, launcher, Node and exact manifest.
  writeFileSync(join(copy, "ai-runner/dist/task-helper.manifest"), "{}");
  expect(
    (await helperRun(f, cwd, localHelper, request)).response,
  ).toMatchObject({
    code: "build-unavailable",
  });
});

const ptyFixture = resolve("tests/fixtures/project-owner-pty.py");
// Sandboxed CI can deny /dev/tty even inside a new PTY. The native offline
// proof can require it explicitly so a denied prerequisite cannot pass silently.
const ttyProbe = spawnSync("/usr/bin/python3", ["-B", ptyFixture, "--probe"], {
  encoding: "utf8",
  timeout: 1000,
});
const ownerTtyAvailable =
  ttyProbe.status === 0 || process.env.AI_RUNNER_REQUIRE_OWNER_TTY === "1";
const ownerCase = it.skipIf(!ownerTtyAvailable);

function ownerInvocation(
  f: ReturnType<typeof operatorFixture>,
  request: OperatorEffect,
  beforeConfirm: () => void,
) {
  const { fixture, cwd } = f;
  const { path } = installedHelper(fixture.home, "codex");
  const input = join(fixture.root, "owner input.json");
  const output = join(fixture.root, "owner response.json");
  writeFileSync(input, JSON.stringify(request));
  const terminal = spawn(
    "/usr/bin/python3",
    ["-B", ptyFixture, path, input, output],
    {
      cwd,
      env: { HOME: fixture.home, PATH: "/usr/bin:/bin" },
    },
  );
  return new Promise<unknown>((resolve, reject) => {
    let buffer = "";
    let diagnostic = "";
    terminal.stderr.on("data", (value: Buffer) => {
      diagnostic += value.toString("utf8");
    });
    let confirmed = false;
    const timeout = setTimeout(() => {
      terminal.kill("SIGTERM");
      reject(
        Error("The owner fixture did not complete its terminal interaction."),
      );
    }, 7500);
    terminal.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const code = /Type (confirm [a-f0-9]{20}) to authorize/u.exec(
        buffer,
      )?.[1];
      if (confirmed || !code) return;
      try {
        expect(buffer).toContain(JSON.stringify(request.operation));
        expect(buffer).toContain(
          JSON.stringify(
            "ref" in request.expect ? request.expect.ref : request.expect.base,
          ),
        );
        beforeConfirm();
        confirmed = true;
        terminal.stdin.write(`${code}\n`);
      } catch (error) {
        terminal.kill("SIGTERM");
        reject(error);
      }
    });
    terminal.on("error", reject);
    terminal.on("close", () => {
      clearTimeout(timeout);
      terminal.stdin.destroy();
      try {
        if (!confirmed)
          throw Error(
            `Owner challenge was missing: ${buffer} ${diagnostic} ${existsSync(output) ? readFileSync(output, "utf8") : ""}`,
          );
        resolve(JSON.parse(readFileSync(output, "utf8")));
      } catch (error) {
        reject(error);
      }
    });
  });
}

ownerCase(
  "rechecks the generation under the task writer lock before executing the approved plan",
  { timeout: 10_000 },
  async ({ onTestFinished }) => {
    const f = projectCli();
    onTestFinished(f.dispose);
    const test = operatorFixture(f);
    const checkpoint = test.seed("approved");
    const request = {
      version: 1,
      operation: "execute",
      project: f.repo,
      home: test.home,
      task: checkpoint.task,
      expect: checkpoint.expect,
    };
    const result = await ownerInvocation(
      test,
      decodeOperatorRequest(request) as OperatorEffect,
      () => {
        using writer = taskWriter(checkpoint.directory, false);
        const task = loadTask(checkpoint.directory);
        writer.save(recordTask(task, 3, "concurrent revision fixture", null));
      },
    );
    expect(result).toMatchObject({ kind: "error", code: "stale-state" });
    expect(loadTask(checkpoint.directory)).toMatchObject({
      approval: "operator",
      phase: "approved",
    });
    expect(existsSync(join(f.home, "call-0"))).toBe(false);
  },
);

ownerCase(
  "accepts a trusted operator confirmation of the reviewed reference exactly once",
  { timeout: 10_000 },
  async ({ onTestFinished }) => {
    const f = projectCli();
    onTestFinished(f.dispose);
    const test = operatorFixture(f);
    const checkpoint = test.seed("reviewed");
    const request = {
      version: 1,
      operation: "approve",
      project: f.repo,
      home: test.home,
      task: checkpoint.task,
      expect: checkpoint.expect,
    };
    const result = await ownerInvocation(
      test,
      decodeOperatorRequest(request) as OperatorEffect,
      () => {},
    );
    expect(result).toMatchObject({
      kind: "result",
      taskArgv: [
        "--json",
        "--home",
        test.home,
        "task",
        "approve",
        checkpoint.task,
        "--ref",
        checkpoint.expect.ref,
      ],
      data: {
        phase: "approved",
        ref: checkpoint.expect.ref,
        generation: checkpoint.expect.generation + 1,
      },
    });
    expect(loadTask(checkpoint.directory).approval).toBe("operator");
    expect(existsSync(join(f.home, "call-0"))).toBe(false);
  },
);

ownerCase(
  "rejects recipe drift after the owner reviews creation inputs",
  { timeout: 10_000 },
  async ({ onTestFinished }) => {
    const f = projectCli();
    onTestFinished(f.dispose);
    const test = operatorFixture(f);
    const request = {
      version: 1,
      operation: "plan",
      project: f.repo,
      home: test.home,
      config: test.config,
      text: "Update the reader.",
      expect: {
        base: test.base,
        settings: projectSettingsReference(test.settings),
      },
    } as const;
    const result = await ownerInvocation(test, request, () => {
      const recipe = JSON.parse(readFileSync(test.config, "utf8"));
      writeFileSync(test.config, JSON.stringify({ ...recipe, maxCalls: 21 }));
    });
    expect(result).toMatchObject({ kind: "error", code: "stale-state" });
    expect(readdirSync(join(test.home, "project-tasks"))).toEqual([]);
    expect(existsSync(join(f.home, "call-0"))).toBe(false);
  },
);

ownerCase(
  "refuses a substituted store after the owner reviews the exact approval",
  { timeout: 10_000 },
  async ({ onTestFinished }) => {
    const f = projectCli();
    onTestFinished(f.dispose);
    const test = operatorFixture(f);
    const checkpoint = test.seed("reviewed");
    const request = {
      version: 1,
      operation: "approve",
      project: f.repo,
      home: test.home,
      task: checkpoint.task,
      expect: checkpoint.expect,
    } as const;
    const saved = join(f.root, "Preserved private store");
    const different = join(f.root, "Unselected store");
    const result = await ownerInvocation(test, request, () => {
      mkdirSync(different, { mode: 0o700 });
      renameSync(test.home, saved);
      symlinkSync(different, test.home);
    });
    expect(result).toMatchObject({ kind: "error", code: "stale-state" });
    expect(readdirSync(different)).toEqual([]);
    expect(
      loadTask(join(saved, "project-tasks", checkpoint.task)).approval,
    ).toBeNull();
  },
);

it("refuses an executable supplied directly to the launcher's fixed handoff", ({
  onTestFinished,
}) => {
  const f = projectCli();
  onTestFinished(f.dispose);
  const marker = join(f.root, "foreign executable launched");
  const executable = join(f.root, "fake node");
  writeFileSync(executable, `#!/bin/bash\n: > '${marker}'\n`, { mode: 0o700 });
  const direct = spawnSync(
    join(checkout, "bin/ai-runner"),
    ["--task-helper-v1", executable, "1".repeat(64), "inspect"],
    { cwd: f.repo, encoding: "utf8" },
  );
  expect(direct.status).toBe(2);
  expect(existsSync(marker)).toBe(false);
});

ownerCase(
  "rejects a same-path private store replacement carrying the exact reviewed checkpoint",
  { timeout: 10_000 },
  async ({ onTestFinished }) => {
    const f = projectCli();
    onTestFinished(f.dispose);
    const test = operatorFixture(f);
    const checkpoint = test.seed("reviewed");
    const request = {
      version: 1,
      operation: "approve",
      project: f.repo,
      home: test.home,
      task: checkpoint.task,
      expect: checkpoint.expect,
    } as const;
    const saved = join(f.root, "Unmoved checkpoint contents");
    const result = await ownerInvocation(test, request, () => {
      renameSync(test.home, saved);
      cpSync(saved, test.home, { recursive: true });
      chmodSync(test.home, 0o700);
    });
    expect(result).toMatchObject({ kind: "error", code: "stale-state" });
    expect(loadTask(checkpoint.directory).approval).toBeNull();
    expect(
      loadTask(join(saved, "project-tasks", checkpoint.task)).approval,
    ).toBeNull();
  },
);

it("validates handoff ownership before sourcing a receipt-matching helper", ({
  onTestFinished,
}) => {
  const f = projectCli();
  onTestFinished(f.dispose);
  const candidate = join(f.root, "Untrusted checkout");
  const bin = join(candidate, "bin");
  const dist = join(candidate, "ai-runner/dist");
  mkdirSync(bin, { recursive: true });
  mkdirSync(dist, { recursive: true });
  chmodSync(bin, 0o775);
  const launcher = join(bin, "ai-runner");
  copyFileSync(join(checkout, "bin/ai-runner"), launcher);
  const marker = join(f.root, "unverified helper ran");
  const script = `#!/bin/bash\n: > '${marker}'\n`;
  writeFileSync(join(bin, "ai-runner-task"), script, { mode: 0o700 });
  writeFileSync(
    join(dist, "task-helper.bind"),
    [
      "ai-runner-task-1",
      "/unused/node",
      "unused",
      "unused",
      hash(script),
      "",
    ].join("\n"),
  );
  const result = spawnSync(launcher, ["--task-helper-v1", "inspect"], {
    cwd: f.repo,
    encoding: "utf8",
  });
  expect(result.status).toBe(2);
  expect(existsSync(marker)).toBe(false);
});
