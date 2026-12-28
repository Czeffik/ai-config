import { expect, test } from "vitest";
import { decode } from "../../src/interfaces/cli/cli.js";

test("local integration accepts a task ID with no transferred approval", () => {
  // given: an identified task
  const args = ["local-integrate", "task-1"];
  // when: requesting a preview
  const request = decode(args);
  // then: only interactive decisions can grant the exact pair
  expect(request.flags).toEqual({});
  expect(() => decode(["local-integrate"])).toThrow();
  for (const flag of [
    "--authorize",
    "--accept-credit-risk",
    "--live",
    "--preview",
    "--resume",
  ])
    expect(() => decode([...args, flag])).toThrow();
});
