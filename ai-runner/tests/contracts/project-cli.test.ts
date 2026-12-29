import { it, expect, vi } from "vitest";
import { decode, runCli } from "../../src/interfaces/cli/cli.js";
import { decodeTask } from "../../src/interfaces/cli/project.js";

it("decodes a local task separately from a registered plan", async () => {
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
it.each([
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

it("quotes the explicit task home in suggested commands", async () => {
  // given: an operator using an alternate private store
  const { plannedTask } = await import("../fixtures/project-task.js");
  const { nextCommand } = await import("../../src/interfaces/cli/project.js");
  // when: the reviewed plan needs approval
  const command = nextCommand(plannedTask(), "/private/tmp/test user's store");
  // then: the next invocation selects the same directory
  expect(command).toContain(
    "--home '/private/tmp/test user'\\''s store' task approve",
  );
});
