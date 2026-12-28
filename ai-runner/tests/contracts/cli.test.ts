import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { modelPreview } from "../../src/infrastructure/config/models.js";
import { checkpointText } from "../../src/interfaces/cli/checkpoint.js";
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

it("decodes separate trusted operation and reporting evidence inputs", () => {
  // given: an explicit exact reference and local operator confirmation
  const approval = ["--ref", "plan-ref", "--authorize"];
  expect(
    decode(["approve-baseline", "run", "--completed", "A,C", ...approval]),
  ).toMatchObject({
    operation: "approve-baseline",
    args: ["run"],
    flags: { ref: "plan-ref", completed: "A,C", authorize: true },
  });

  // when: a live operation, incorporation, readiness and acceptance are decoded
  for (const command of ["check", "review", "verify", "fix"])
    expect(decode([command, "run", "--live", ...approval])).toMatchObject({
      operation: command,
      args: ["run"],
      flags: { ref: "plan-ref", authorize: true, live: true },
    });
  for (const command of ["record", "ready"])
    expect(decode([command, "run", ...approval])).toMatchObject({
      operation: command,
      args: ["run"],
      flags: { ref: "plan-ref", authorize: true },
    });
  expect(
    decode(["accept", "run", ...approval, "--receipt", "verified-receipt"]),
  ).toMatchObject({
    operation: "accept",
    flags: { receipt: "verified-receipt" },
  });
  // then: external evidence has a dedicated exact source and binding route
  expect(
    decode([
      "import-usage",
      "run",
      ...approval,
      "--file",
      "/charges.json",
      "--binding",
      "/binding.json",
      "--source",
      "provider",
      "--digest",
      "confirmed",
    ]),
  ).toMatchObject({
    operation: "import-usage",
    flags: {
      file: "/charges.json",
      binding: "/binding.json",
      source: "provider",
      digest: "confirmed",
    },
  });
});

it("displays the exact task hold and incomplete subscriber outcomes in a plain checkpoint", () => {
  const checkpoint = {
    runId: "task",
    phase: "paused",
    planRef: "approved-plan",
    planStatus: "approved",
    head: "task-revision",
    activeSupervisor: false,
    sessionsStarted: 3,
    questions: [],
    effects: [],
    taskHold: {
      reason: "resolver-question",
      binding: { taskHead: "task-revision", mainTip: "main-revision" },
      question: {
        text: "Which refund rule applies?",
        consequences: "The result changes.",
        recommendation: "Use the approved deduction.",
      },
    },
    deliveries: [
      {
        consumer: "candidate",
        eventId: "candidate-event",
        status: "failed",
        enabled: true,
      },
      {
        consumer: "review",
        eventId: "review-event",
        status: "pending",
        enabled: false,
      },
      {
        consumer: "usage",
        eventId: "usage-event",
        status: "acknowledged",
        enabled: true,
      },
    ],
  };
  const text = checkpointText(checkpoint);
  expect(text).toContain(
    "Target sync requires an owner decision (resolver-question)",
  );
  expect(text).toContain("Task task-revision, main main-revision");
  expect(text).toContain("Which refund rule applies?");
  expect(text).toContain("The result changes.");
  expect(text).toContain("Use the approved deduction.");
  expect(text).toContain("Delivery candidate candidate-event (failed)");
  expect(text).toContain("Delivery review review-event (pending, paused)");
  expect(text).not.toContain("Delivery usage");
  expect(text).not.toContain("Open question");
});

it("requires a distinct local experiment verb and refuses repeated settings", () => {
  // given: an explicit local run
  const args = [
    "local",
    "--repo",
    ".",
    "--task",
    "Add lookup",
    "--accept-credit-risk",
  ];
  // when: decoding
  const request = decode(args);
  // then: keep the exception out of production
  expect(request).toMatchObject({
    operation: "local",
    flags: { repo: ".", task: "Add lookup", "accept-credit-risk": true },
  });
  expect(() => decode([...args, "--task", "overwrite"])).toThrow();
  expect(() => decode(["execute", "one", "--accept-credit-risk"])).toThrow();
});

it("advertises context selection for interactive execution in CLI help", async () => {
  // given: an operator inspecting the available arguments
  const service = vi.fn();
  const io = { output: vi.fn(), error: vi.fn() };
  // when: requesting help without invoking an operation
  const exit = await runCli(["--help"], service, io);
  // then: show both strategy options alongside the required consent flag
  expect(exit).toBe(0);
  expect(service).not.toHaveBeenCalled();
  expect(io.error).not.toHaveBeenCalled();
  expect(io.output).toHaveBeenCalledWith(
    expect.stringContaining(
      "local --repo PATH --task TEXT --accept-credit-risk [--context baseline|team] [--context-config FILE]",
    ),
  );
});

it("exposes a separate offline context preview and rejects contradictory or repeated flags", () => {
  // given: a preview with an explicit strategy and operator preference
  const args = [
    "local",
    "--preview",
    "--repo",
    ".",
    "--task",
    "Find orders",
    "--context",
    "team",
    "--context-config",
    "operator.json",
  ];
  // when: decoding the command and conflicting variants
  const request = decode(args);
  // then: only local accepts context options and preview cannot authorize cost
  expect(request.flags).toMatchObject({
    preview: true,
    context: "team",
    "context-config": "operator.json",
  });
  expect(() => decode([...args, "--accept-credit-risk"])).toThrow("preview");
  expect(() => decode([...args, "--context", "baseline"])).toThrow("Repeated");
  expect(() => decode([...args, "--context-config", "other.json"])).toThrow(
    "Repeated",
  );
  expect(() => decode(["execute", "order", "--context", "team"])).toThrow();
  expect(() => decode(["local", "--preview", "--context", "team"])).toThrow();
  for (const flags of [
    ["--context", "team"],
    ["--context-config", "config.json"],
    ["--preview"],
  ]) {
    expect(() =>
      decode(["local", "--branch", "feature/order", ...flags]),
    ).toThrow();
  }
  expect(() =>
    decode(["local", "--preview", "--context", "arbitrary-module"]),
  ).toThrow("baseline or team");
});
