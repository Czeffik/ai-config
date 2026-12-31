import { it, expect, vi } from "vitest";
import { decode, runCli } from "../../src/interfaces/cli/cli.js";
import { decodeTask, planApproval } from "../../src/interfaces/cli/project.js";

const reviewedRef = "a1b2c3d4e5f67890".repeat(4);
const approvalCode = "a1b2c3d4e5f6";

it("decodes a task plan with explicit model consent", async () => {
  // given: a caller in a linked worktree
  const execute = vi.fn().mockResolvedValue({ data: { phase: "questions" } });
  const io = { output: vi.fn(), error: vi.fn() };
  // when: requesting automatic planning
  const status = await runCli(
    ["--json", "task", "plan", "Sketch an idea", "--live"],
    execute,
    io,
  );
  // then: dispatch once with explicit model consent
  expect(status).toEqual(0);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(decodeTask(execute.mock.calls[0]![0])).toMatchObject({
    action: "plan",
    text: "Sketch an idea",
  });
  expect(JSON.parse(io.output.mock.calls[0]![0])).toEqual({
    phase: "questions",
  });
});
it("distinguishes the recipe preview from a proposed step's guidance", () => {
  // given: an explicit offline settings request
  const request = decode([
    "task",
    "preview",
    "--recipe",
    "--config",
    "recipe.json",
  ]);
  // when: decoding both forms without granting project trust
  // then: only a guidance preview names a step file
  expect(decodeTask(request)).toMatchObject({
    action: "preview",
    config: "recipe.json",
    text: "",
  });
  expect(decodeTask(decode(["task", "preview", "orders.json"])).text).toBe(
    "orders.json",
  );
});
it.each([
  ["preview", "--recipe", "orders.json"],
  ["preview", "--recipe", "--live"],
  ["preview"],
  ["preview", "orders.json", "--live"],
  ["preview", "orders.json", "--trust-project"],
  ["plan", "No consent"],
  ["init", "--live"],
  ["report", "../outside"],
  ["status", "aaaaaaaaaaaa", "--live"],
  ["accept", "aaaaaaaaaaaa", "--delegated"],
  ["execute", "aaaaaaaaaaaa", "--live"],
  ["approve", "aaaaaaaaaaaa"],
])("rejects invalid task options %j", (...args) => {
  // when: authorization is missing or supplied to the wrong command
  const invoke = () => decodeTask(decode(["task", ...args]));
  // then: input cannot reach the operation
  expect(invoke).toThrow();
});

it("uses the first 12 characters as the exact interactive approval code", () => {
  // given: a full reviewed plan reference
  const approval = planApproval(reviewedRef);
  // when: the operator types the expected prefix
  const accepted = approval.matches(approvalCode);
  // then: the displayed code is the prefix and the submission matches
  expect(approval.code).toBe(approvalCode);
  expect(accepted).toBe(true);
});

it.each([
  ["blank", ""],
  ["a different code", "a1b2c3d4e5f0"],
  ["a short code", approvalCode.slice(0, -1)],
  ["a long code", `${approvalCode}0`],
  ["uppercase", approvalCode.toUpperCase()],
  ["leading whitespace", ` ${approvalCode}`],
  ["trailing whitespace", `${approvalCode} `],
  ["the full reference", reviewedRef],
])("rejects %s at the interactive approval prompt", (_label, value) => {
  // given: an approval code for the reviewed plan
  const approval = planApproval(reviewedRef);
  // when: the operator submits the value
  const accepted = approval.matches(value);
  // then: the submission does not match
  expect(accepted).toBe(false);
});

it("quotes the explicit task home in suggested commands", async () => {
  // given: an operator using an alternate private store
  const { plannedTask } = await import("../fixtures/project-task.js");
  const { nextCommand } = await import("../../src/interfaces/cli/project.js");
  const task = plannedTask({ ref: reviewedRef });
  // when: the reviewed plan needs approval
  const command = nextCommand(task, "/private/tmp/test user's store");
  // then: the next invocation selects the same directory and full reference
  expect(command).toContain(
    "--home '/private/tmp/test user'\\''s store' task approve",
  );
  expect(command?.endsWith(` --ref ${reviewedRef}`)).toBe(true);
});

it("offers revision with the exact reference after a legacy detail stop", async () => {
  // given: a settled checkpoint written before planning stopped in blocked
  const { plannedTask } = await import("../fixtures/project-task.js");
  const { nextCommand } = await import("../../src/interfaces/cli/project.js");
  const task = plannedTask({
    phase: "detailing",
    ref: reviewedRef,
    stop: "Unresolved guidance. Inspect the private report before continuing.",
  });
  // when: the operator inspects this checkpoint and an ordinary checkpoint
  const command = nextCommand(task);
  const continuing = nextCommand({ ...task, stop: null });
  // then: only the ordinary checkpoint suggests replaying the workflow
  expect(command).toMatch(/^Inspect the private report/);
  expect(command).toContain(`task revise ${task.id}`);
  expect(command).toContain(`--ref ${reviewedRef} --live`);
  expect(command).not.toContain("task resume");
  expect(continuing).toBe(`ai-runner task resume ${task.id} --live`);
});

it("offers inspection alone when the checked task has lost a reserved receipt", async () => {
  // given: a stopped writer's journal no longer settles its check
  const { plannedTask, edit, review } =
    await import("../fixtures/project-task.js");
  const { taskHarness } = await import("../fixtures/project-flow.js");
  const { driveTask } = await import("../../src/domain/project-flow.js");
  const { nextCommand } = await import("../../src/interfaces/cli/project.js");
  const h = taskHarness([edit, review]);
  await driveTask(
    plannedTask({ phase: "approved", approval: "operator" }),
    h.ports,
  );
  const saved = h.states.find((t) => t.phase === "code-review" && !t.pending)!;
  // when: resumption detects the missing receipt
  const out = await driveTask(
    { ...saved, history: saved.history.slice(0, -1) },
    h.ports,
  );
  if (out.kind !== "changed") throw Error();
  // then: the same checkpoint cannot safely offer execution or replanning
  expect(nextCommand(out.task)).toMatch(
    /^Inspect the unresolved review evidence/,
  );
  expect(nextCommand(out.task)).not.toMatch(/--live|task (resume|revise)/);
});
