import { expect, test } from "vitest";
import { decode } from "../../src/interfaces/cli/cli.js";

test("keeps local work permission distinct from credit consent and read-only inspection", () => {
  // given: an owner-supplied branch and an optional discovery ID
  const args = ["local", "--branch", "feature/add-amount"];
  // when: the CLI decodes the requests
  const work = decode(args);
  const discovery = decode(["--json", "local-status"]);
  const status = decode(["local-status", "task-1"]);
  // then: work grants neither credits nor tracked authorization
  expect(work.flags).toEqual({ branch: "feature/add-amount" });
  expect(discovery.args).toEqual([]);
  expect(status.args).toEqual(["task-1"]);
  expect(() => decode([...args, "--branch", "feature/other"])).toThrow();
  expect(() => decode(["local-status", "--authorize"])).toThrow();
  expect(() => decode(["local-status", "one", "two"])).toThrow();
});
