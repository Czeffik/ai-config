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

  it.each([
    ["task", "approve", "0123456789ab", "--ref", "one", "--ref", "two"],
    [
      "task",
      "execute",
      "0123456789ab",
      "--live",
      "--trust-project",
      "--authorize",
    ],
    ["task", "status", "0123456789ab", "--session", "old"],
    ["task", "accept", "0123456789ab", "--ref", "head", "--receipt", "legacy"],
    ["models", "deliver-task", "--provider", "openai", "--live"],
    ["help", "--", "status"],
  ])(
    "rejects ambiguous or unsupported %s options before dispatch",
    async (...args) => {
      // given: a service that must never see invalid flags
      const service = vi.fn();
      const io = { output: vi.fn(), error: vi.fn() };
      // when: requesting either presentation
      for (const prefix of [[], ["--json"]])
        expect(await runCli([...prefix, ...args], service, io)).toBe(2);
      // then: only a usage diagnostic
      expect(service).not.toHaveBeenCalled();
      expect(io.output).not.toHaveBeenCalled();
      expect(io.error).toHaveBeenCalledWith(expect.stringContaining("[usage]"));
    },
  );
});
