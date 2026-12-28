import { expect, test } from "vitest";
import { decode } from "../../src/interfaces/cli/cli.js";

test("reconciliation carries no launch or credit grant", () => {
  // given: an identified owner operation
  const id = "task-1";
  // when: decoding reconciliation and a separate restart
  const inspect = decode(["local-recover", id]);
  const resume = decode([
    "local-resume",
    id,
    "--authorize",
    "--accept-credit-risk",
  ]);
  // then: recovery cannot accept execution, settings or substitute repository arguments
  expect(inspect.flags).toEqual({});
  expect(resume.flags).toEqual({ authorize: true, "accept-credit-risk": true });
  for (const flag of [
    "--authorize",
    "--accept-credit-risk",
    "--repo",
    "--task",
    "--image",
  ])
    expect(() => decode(["local-recover", id, flag])).toThrow();
  expect(() => decode(["local-resume", id, "--repo", "replacement"])).toThrow();
});
