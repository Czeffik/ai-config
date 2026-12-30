import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { modelPreview } from "../../src/infrastructure/config/models.js";
import { runCli } from "../../src/interfaces/cli/cli.js";

const previews = JSON.parse(
  readFileSync(
    new URL("../fixtures/model-previews.json", import.meta.url),
    "utf8",
  ),
) as { provider: string }[];

describe("package-local CLI contracts", () => {
  it.each(previews)(
    "reports every configured role and its selection sources for $provider",
    async (expected) => {
      // given: the packaged configuration and a JSON request
      const io = { output: vi.fn(), error: vi.fn() };
      const args = [
        "--json",
        "models",
        "deliver-task",
        "--provider",
        expected.provider,
      ];
      // when: requesting an offline preview
      const status = await runCli(
        args,
        async (request) => {
          expect(request.operation).toBe("models");
          return modelPreview(request.args[0]!, String(request.flags.provider));
        },
        io,
      );
      // then: the full public payload retains configuration provenance
      expect(status).toBe(0);
      expect(io.error).not.toHaveBeenCalled();
      expect(io.output).toHaveBeenCalledOnce();
      expect(JSON.parse(io.output.mock.calls[0]![0])).toEqual(expected);
    },
  );

  it.each([
    ["not-a-command"],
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
