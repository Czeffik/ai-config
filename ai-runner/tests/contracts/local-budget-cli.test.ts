import { expect, test, vi } from "vitest";
import { decode, runCli } from "../../src/interfaces/cli/cli.js";

test("advertises and decodes inspection without execution consent", async () => {
  // given: a preview invocation and the help command
  const io = { output: vi.fn(), error: vi.fn() };
  const dispatch = vi.fn();
  const preview = ["--json", "local", "--preview", "--settings", "limits.json"];
  // when: requesting help and decoding preview
  expect(await runCli(["help"], dispatch, io)).toBe(0);
  // then: expose a distinct, read-only invocation
  expect(io.output).toHaveBeenCalledWith(
    expect.stringContaining("local --preview [--settings FILE]"),
  );
  expect(dispatch).not.toHaveBeenCalled();
  expect(decode(preview)).toMatchObject({
    operation: "local",
    args: [],
    flags: { json: true, preview: true, settings: "limits.json" },
  });
});

test.each([
  ["--branch", "feature/add-amount"],
  ["--repo", "."],
  ["--task", "Add lookup"],
  ["--image", "sha256:image"],
  ["--accept-credit-risk"],
  ["--preview"],
  ["--settings", "another.json"],
])(
  "rejects ambiguous local budget preview flags %j before dispatch",
  async (...flags) => {
    // given: a preview mixed with conflicting or repeated flags
    const io = { output: vi.fn(), error: vi.fn() };
    const dispatch = vi.fn();
    // when: invoking the public CLI decoder
    const status = await runCli(
      ["--json", "local", "--preview", "--settings", "limits.json", ...flags],
      dispatch,
      io,
    );
    // then: report a usage error without executing either route
    expect(status).toBe(2);
    expect(dispatch).not.toHaveBeenCalled();
    expect(io.output).not.toHaveBeenCalled();
    expect(io.error).toHaveBeenCalledWith(expect.stringContaining("[usage]"));
  },
);

test("keeps local settings and credit consent out of tracked delivery", () => {
  // given: a tracked preview command
  const preview = ["execute", "recorded-run", "--preview"];
  // when: decoding it and trying local-only options
  // then: tracked preview still works and accepts neither local option
  expect(decode(preview)).toMatchObject({ operation: "execute" });
  expect(() => decode([...preview, "--settings", "limits.json"])).toThrow();
  expect(() => decode([...preview, "--accept-credit-risk"])).toThrow();
});
