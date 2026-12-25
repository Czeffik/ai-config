import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { modelPreview } from "../../src/infrastructure/config/models.js";
import { decode, runCli } from "../../src/interfaces/cli/cli.js";

const legacyModels = JSON.parse(
  readFileSync(
    new URL("../../../tests/runner-contract/models.json", import.meta.url),
    "utf8",
  ),
) as {
  scenarios: {
    name: string;
    arguments: string[];
    exit_code: number;
    stdout: string;
  }[];
};

describe("package-local CLI contracts", () => {
  it.each(
    legacyModels.scenarios.filter(({ name }) => name.startsWith("models-")),
  )(
    "preserves the pinned $name payload and selection provenance",
    ({ arguments: args, stdout, exit_code }) => {
      const request = decode(args);
      expect(request.operation).toBe("models");
      const result = modelPreview(
        request.args[0]!,
        String(request.flags.provider),
      );
      expect(exit_code).toBe(0);
      expect(result.data).toEqual(JSON.parse(stdout));
    },
  );

  it("rejects the historical unknown command before a service is invoked", async () => {
    const scenario = legacyModels.scenarios.find(
      ({ name }) => name === "unknown-command",
    )!;
    const service = vi.fn();
    const io = { output: vi.fn(), error: vi.fn() };
    expect(await runCli(scenario.arguments, service, io)).toBe(
      scenario.exit_code,
    );
    expect(service).not.toHaveBeenCalled();
    expect(io.output).not.toHaveBeenCalled();
    expect(io.error).toHaveBeenCalledWith(expect.stringContaining("[usage]"));
  });

  it("preserves exact planning, preview and reconciliation arguments across presentation modes", () => {
    const plan = ["approve", "one", "--ref", "sha256:example", "--authorize"];
    expect(decode(plan)).toEqual({
      operation: "approve",
      args: ["one"],
      flags: { ref: "sha256:example", authorize: true },
    });
    expect(decode(["--json", ...plan])).toEqual(decode([...plan, "--json"]));
    expect(
      decode(["assign", "one", "B", "--ref", "ref", "--preview"]),
    ).toMatchObject({
      args: ["one", "B"],
      flags: { ref: "ref", preview: true },
    });
    expect(
      decode([
        "reconcile",
        "one",
        "--ref",
        "ref",
        "--effect",
        "fx",
        "--inspect",
      ]),
    ).toMatchObject({ flags: { ref: "ref", effect: "fx", inspect: true } });
    expect(() =>
      decode(["approve", "one", "--ref", "x", "--ref", "y", "--authorize"]),
    ).toThrow("Repeated options");
  });

  it.each([
    "check",
    "review",
    "verify",
    "ready",
    "record",
    "accept",
    "plan-review",
    "approve",
  ])(
    "keeps free-text %s out of the service in either presentation mode",
    async (command) => {
      const service = vi.fn();
      const io = { output: vi.fn(), error: vi.fn() };
      const args = [command, "one", "oid", "trusted claim"];
      for (const invocation of [args, ["--json", ...args]]) {
        expect(await runCli(invocation, service, io)).toBe(1);
      }
      expect(service).not.toHaveBeenCalled();
      expect(io.output).not.toHaveBeenCalled();
      expect(io.error).toHaveBeenCalledWith(
        expect.stringContaining("[untrusted-evidence]"),
      );
    },
  );
});
